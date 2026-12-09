/**
 * 战役遭遇里 DM 共享音乐：DM 在浏览器里选一个标签页（或整个屏幕）连声音一起共享，可以再加几个标签页，
 * 在本机混成一路（各自调音量），经 WebRTC 直接发给每个玩家（点对点，不经服务器），服务器只转握手消息（/encounters/:id/rtc）。
 *
 * 握手（都走服务器转发；to 空 = 发给其他所有人）：
 *   玩家进来 → 所有人：who        DM 开始共享 → 所有人：hello
 *   DM → 玩家：hello（回 who）     玩家 → DM：want
 *   DM → 玩家：offer               玩家 → DM：answer          双方：ice
 *   DM 停止 → 所有人：bye
 *
 * 断了自动重连：玩家这边连接失败 / 掉线几秒没恢复，就隔 1、2、4、8、15、30 秒各向 DM 要一次（want），
 * 连上为止；都不行才停下来报错，留一个「重新连接」按钮。DM 共享期间每 30 秒喊一声 hello，没连上的玩家听到会自己来要。
 */
import { useSyncExternalStore } from 'react';
import { api } from './api';

export interface MusicUi {
  /** 我在共享：几个人连上了；混进去的每一路声音（标签页 / 窗口 / 屏幕） */
  hosting: boolean;
  listeners: number;
  sources: { id: number; label: string; volume: number }[];
  /** 我在听：谁在放、要不要点一下才能出声（浏览器不让网页自己出声） */
  from: string | null;
  playing: boolean;
  blocked: boolean;
  /** 断了，正在自动重连 */
  reconnecting: boolean;
  /** 自动重连没成功：给一个手动「重新连接」的按钮 */
  lost: boolean;
  volume: number;
  muted: boolean;
  error: string | null;
}

interface Signal { from: string; fromName: string; fromRole: 'dm' | 'player'; data: { t: string; sdp?: string; ice?: RTCIceCandidateInit } }

// 几家公共 STUN（谷歌的在国内可能连不上，多放几个）
const ICE: RTCIceServer[] = [
  { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] },
  { urls: 'stun:stun.miwifi.com:3478' },
];

const VOL_KEY = 'dnd.music.volume';
const loadVol = (): number => { try { const v = Number(localStorage.getItem(VOL_KEY)); return Number.isFinite(v) && v > 0 ? Math.min(1, v) : 0.6; } catch { return 0.6; } };

let ui: MusicUi = { hosting: false, listeners: 0, sources: [], from: null, playing: false, blocked: false, reconnecting: false, lost: false, volume: loadVol(), muted: false, error: null };
const subs = new Set<() => void>();
const set = (p: Partial<MusicUi>) => { ui = { ...ui, ...p }; for (const l of subs) l(); };

let enc: string | null = null;
let me: string | null = null;
/** DM：共享出去的声音（混音后的那一路）+ 每个玩家一条连接 */
let local: MediaStream | null = null;
/**
 * DM：混音。每次「共享 / 再加一个」选的标签页是一路，各接一个音量，汇到 dest；发给玩家的始终是 dest 那一条，
 * 所以中途加减标签页不用和玩家重新握手。混音不接 ctx.destination，DM 本机不会多放一遍。
 */
let mix: { ctx: AudioContext; dest: MediaStreamAudioDestinationNode; bus: DynamicsCompressorNode } | null = null;
interface Source { id: number; label: string; stream: MediaStream; node: MediaStreamAudioSourceNode; gain: GainNode }
const sources = new Map<number, Source>();
let sourceSeq = 0;
const SURFACE: Record<string, string> = { browser: '标签页', window: '窗口', monitor: '屏幕' };
const out = new Map<string, Pc>();
/** 玩家：连着 DM 的那条 */
let inbound: { host: string; pc: Pc; since: number } | null = null;
let audio: HTMLAudioElement | null = null;
/** 玩家：在放音乐的那个人（断了之后向他重新要）；自动重连试到第几次 */
let host: { id: string; name: string } | null = null;
let retryN = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let beat: ReturnType<typeof setInterval> | null = null;
const RETRY_MS = [1000, 2000, 4000, 8000, 15000, 30000];

/** 一条连接 + 对方描述还没到时先攒着的 ICE 候选 */
interface Pc { pc: RTCPeerConnection; queue: RTCIceCandidateInit[] }

function send(data: Record<string, unknown>, to?: string): void {
  if (!enc || !me) return;
  api('POST', `encounters/${enc}/rtc`, { from: me, ...(to ? { to } : {}), data }).catch(() => { /* 握手丢一条：对方会超时重来 */ });
}

/** Opus 开立体声、码率拉高（默认是单声道语音档） */
function hifi(sdp: string): string {
  const pt = sdp.match(/a=rtpmap:(\d+) opus\/48000\/2/i)?.[1];
  if (!pt) return sdp;
  return sdp.replace(new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`), (_m, p: string) =>
    `a=fmtp:${pt} ${p.split(';').filter((x) => !/^(stereo|sprop-stereo|maxaveragebitrate|usedtx)=/.test(x.trim())).join(';')};stereo=1;sprop-stereo=1;maxaveragebitrate=256000;usedtx=0`);
}

function makePc(peer: string, onState: () => void): Pc {
  const pc = new RTCPeerConnection({ iceServers: ICE });
  const x: Pc = { pc, queue: [] };
  pc.onicecandidate = (ev) => { if (ev.candidate) send({ t: 'ice', ice: ev.candidate.toJSON() }, peer); };
  pc.onconnectionstatechange = onState;
  return x;
}
async function flush(x: Pc): Promise<void> {
  for (const c of x.queue.splice(0)) await x.pc.addIceCandidate(c).catch(() => {});
}

function syncSources(): void {
  set({ sources: [...sources.values()].map((s) => ({ id: s.id, label: s.label, volume: s.gain.gain.value })) });
}

function countListeners(): void {
  set({ listeners: [...out.values()].filter((x) => x.pc.connectionState === 'connected').length });
}

/* ───── DM：共享 ───── */

async function offerTo(peer: string): Promise<void> {
  if (!local) return;
  out.get(peer)?.pc.close();
  const x = makePc(peer, () => {
    const st = x.pc.connectionState;
    if (st === 'failed' || st === 'closed') { x.pc.close(); if (out.get(peer) === x) out.delete(peer); }
    countListeners();
  });
  out.set(peer, x);
  for (const t of local.getAudioTracks()) {
    const sender = x.pc.addTrack(t, local);
    const p = sender.getParameters();
    p.encodings = (p.encodings?.length ? p.encodings : [{}]).map((e) => ({ ...e, maxBitrate: 256_000 }));
    sender.setParameters(p).catch(() => {});
  }
  const offer = await x.pc.createOffer();
  offer.sdp = hifi(offer.sdp ?? '');
  await x.pc.setLocalDescription(offer);
  send({ t: 'offer', sdp: offer.sdp }, peer);
}

/* ───── 玩家：收听 ───── */

function clearRetry(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  retryN = 0;
}

/** 不听了（DM 停了、离开遭遇、自己开始共享）。keepHost = 只是放弃这一轮重连，记着是谁在放，方便手动再连 */
function stopListening(keepHost = false): void {
  clearRetry();
  inbound?.pc.pc.close();
  inbound = null;
  if (!keepHost) host = null;
  if (audio) { audio.pause(); audio.srcObject = null; }
  set({ from: null, playing: false, blocked: false, reconnecting: false, lost: keepHost && !!host });
}

/** 断了：过一会儿向 DM 再要一次；要了还没连上就按更长的间隔接着要，试完为止 */
function scheduleReconnect(firstDelay?: number): void {
  if (retryTimer || !host || local) return;
  if (retryN >= RETRY_MS.length) {
    stopListening(true);
    set({ error: '音频连接已断开且自动重连失败，请点击「重新连接」重试；若持续失败，当前网络环境可能需要启用服务器中继。' });
    return;
  }
  set({ reconnecting: true, error: null });
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (!host || local) return;
    const st = inbound?.pc.pc.connectionState;
    if (st === 'connected') { clearRetry(); set({ reconnecting: false }); return; }
    // 新的一轮握手刚开始（10 秒内）：别打断它，过会儿再看
    if ((st === 'new' || st === 'connecting') && Date.now() - inbound!.since < 10_000) { scheduleReconnect(2000); return; }
    retryN++;
    send({ t: 'want' }, host.id);
    scheduleReconnect();
  }, firstDelay ?? RETRY_MS[retryN]);
}

async function play(): Promise<void> {
  if (!audio) return;
  try { await audio.play(); set({ playing: true, blocked: false }); } catch { set({ blocked: true }); }
}

async function onOffer(s: Signal): Promise<void> {
  inbound?.pc.pc.close();
  const x = makePc(s.from, () => {
    if (inbound?.pc !== x) return;   // 已经换成新的连接了
    const st = x.pc.connectionState;
    if (st === 'connected') { clearRetry(); set({ reconnecting: false, lost: false, error: null }); }
    else if (st === 'failed') scheduleReconnect();
    // 掉线常常几秒内自己恢复：等 5 秒还没好再重连
    else if (st === 'disconnected') scheduleReconnect(5000);
  });
  inbound = { host: s.from, pc: x, since: Date.now() };
  host = { id: s.from, name: s.fromName };
  set({ from: s.fromName, error: null, lost: false });
  x.pc.ontrack = (ev) => {
    if (!audio) { audio = new Audio(); audio.autoplay = true; }
    audio.srcObject = ev.streams[0] ?? new MediaStream([ev.track]);
    audio.volume = ui.volume;
    audio.muted = ui.muted;
    void play();
  };
  await x.pc.setRemoteDescription({ type: 'offer', sdp: s.data.sdp ?? '' });
  await flush(x);
  const ans = await x.pc.createAnswer();
  ans.sdp = hifi(ans.sdp ?? '');
  await x.pc.setLocalDescription(ans);
  send({ t: 'answer', sdp: ans.sdp }, s.from);
}

/* ───── 对外 ───── */

export const music = {
  /** 进战役遭遇时（连上推送之后）：编号、角色 */
  attach(encounterId: string, peer: string): void {
    if (enc !== encounterId) music.detach();
    enc = encounterId;
    me = peer;
    // 问一声：有人在放吗（DM 会回 hello）。推送断线重连后也会走到这里：连接没在通的话再问一次
    if (!inbound || inbound.pc.pc.connectionState !== 'connected') send({ t: 'who' });
  },
  detach(): void {
    if (ui.hosting) music.stop();
    stopListening();
    enc = null;
    me = null;
  },
  /** 推送里来的握手消息 */
  onSignal(s: Signal): void {
    const t = s.data.t;
    if (t === 'who') { if (local) { const x = out.get(s.from); if (!x || x.pc.connectionState !== 'connected') send({ t: 'hello' }, s.from); } return; }
    if (t === 'hello') {
      if (local) return;
      const st = inbound?.host === s.from ? inbound.pc.pc.connectionState : null;
      // 已经连着、或者刚开始握手（10 秒内）的不重复要
      if (st === 'connected' || ((st === 'new' || st === 'connecting') && Date.now() - inbound!.since < 10_000)) return;
      host = { id: s.from, name: s.fromName };
      send({ t: 'want' }, s.from);
      return;
    }
    if (t === 'want') { if (local) void offerTo(s.from).catch((e) => set({ error: `无法连接 ${s.fromName}：${(e as Error).message}` })); return; }
    if (t === 'offer') { if (!local) void onOffer(s).catch((e) => set({ error: '接收音频失败：' + (e as Error).message })); return; }
    if (t === 'answer') {
      const x = out.get(s.from);
      if (x) void x.pc.setRemoteDescription({ type: 'answer', sdp: s.data.sdp ?? '' }).then(() => flush(x)).catch(() => {});
      return;
    }
    if (t === 'ice' && s.data.ice) {
      const x = out.get(s.from) ?? (inbound?.host === s.from ? inbound.pc : null);
      if (!x) return;
      if (x.pc.remoteDescription) void x.pc.addIceCandidate(s.data.ice).catch(() => {});
      else x.queue.push(s.data.ice);
      return;
    }
    if (t === 'bye' && inbound?.host === s.from) stopListening();
  },
  /** DM：选一个标签页 / 屏幕，连声音一起共享（已经在共享时 = 再混进一路） */
  async start(): Promise<void> {
    set({ error: null });
    // 混音器要在点击里同步建好：等选完标签页再建，浏览器可能当它不是用户操作，一直静音
    const fresh = !mix;
    if (!mix) {
      const ctx = new AudioContext({ latencyHint: 'playback' });
      const dest = ctx.createMediaStreamDestination();
      for (const t of dest.stream.getAudioTracks()) t.contentHint = 'music';
      // 几路叠起来可能超过满幅：过一道限幅，免得爆音（平时不到阈值，不改变声音）
      const bus = ctx.createDynamicsCompressor();
      bus.threshold.value = -2;
      bus.knee.value = 0;
      bus.ratio.value = 20;
      bus.attack.value = 0.003;
      bus.release.value = 0.25;
      bus.connect(dest);
      mix = { ctx, dest, bus };
    }
    const dropFresh = () => { if (fresh && !sources.size && mix) { void mix.ctx.close(); mix = null; } };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,   // Chrome 要求带画面；拿到后马上关掉，只留声音
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        // 非标准但 Chrome / Edge 认：默认不列本页、允许系统声音
        ...({ selfBrowserSurface: 'exclude', systemAudio: 'include', preferCurrentTab: false } as Record<string, unknown>),
      });
    } catch (e) {
      dropFresh();
      if ((e as Error).name !== 'NotAllowedError') set({ error: '无法启动共享：' + (e as Error).message });
      return;
    }
    const surface = stream.getVideoTracks()[0]?.getSettings().displaySurface ?? 'browser';
    for (const t of stream.getVideoTracks()) { t.stop(); stream.removeTrack(t); }
    const tracks = stream.getAudioTracks();
    if (!tracks.length || !mix) {
      dropFresh();
      set({ error: '未检测到音频轨道：共享标签页时请勾选「同时共享标签页音频」，共享屏幕时请勾选「共享系统音频」。' });
      return;
    }
    const { ctx, dest, bus } = mix;
    void ctx.resume();
    const id = ++sourceSeq;
    const kind = SURFACE[surface] ?? '标签页';
    // 编号取最小的空号（去掉过的号可以再用，不会和留着的重名）
    const used = new Set([...sources.values()].map((s) => s.label));
    let n = 1;
    while (used.has(`${kind} ${n}`)) n++;
    const node = ctx.createMediaStreamSource(stream);
    const gain = ctx.createGain();
    node.connect(gain).connect(bus);
    sources.set(id, { id, label: `${kind} ${n}`, stream, node, gain });
    // 在浏览器自带的「停止共享」条上点了停：只去掉这一路
    for (const t of tracks) t.onended = () => music.removeSource(id);
    syncSources();
    if (local) return;   // 已经在共享：玩家那边自动听到新混进来的这一路
    local = dest.stream;
    stopListening();
    set({ hosting: true, listeners: 0 });
    send({ t: 'hello' });
    // 每 30 秒喊一声：中途进来的、断了没连回来的玩家听到会自己来要
    beat = setInterval(() => { if (local) send({ t: 'hello' }); }, 30_000);
  },
  /** DM：去掉混音里的一路；一路都不剩就停止共享 */
  removeSource(id: number): void {
    const s = sources.get(id);
    if (!s) return;
    sources.delete(id);
    s.node.disconnect();
    s.gain.disconnect();
    for (const t of s.stream.getTracks()) { t.onended = null; t.stop(); }
    if (!sources.size) music.stop();
    else syncSources();
  },
  setSourceVolume(id: number, v: number): void {
    const s = sources.get(id);
    if (!s) return;
    s.gain.gain.value = Math.max(0, Math.min(1.5, v));
    syncSources();
  },
  stop(): void {
    if (beat) clearInterval(beat);
    beat = null;
    for (const x of out.values()) x.pc.close();
    out.clear();
    for (const s of sources.values()) for (const t of s.stream.getTracks()) { t.onended = null; t.stop(); }
    sources.clear();
    if (mix) { void mix.ctx.close(); mix = null; }
    const was = !!local;
    local = null;
    if (was) send({ t: 'bye' });
    set({ hosting: false, listeners: 0, sources: [] });
  },
  /** 玩家：手动重新连接（自动重连没成功之后）。知道是谁在放就直接向他要，同时问一声所有人 */
  reconnect(): void {
    if (local) return;
    clearRetry();
    set({ error: null, lost: false, reconnecting: true });
    send({ t: 'who' });
    if (host) { send({ t: 'want' }, host.id); scheduleReconnect(); }
    // 不知道是谁在放：等 8 秒没人应就停下来
    else retryTimer = setTimeout(() => { retryTimer = null; if (!inbound) set({ reconnecting: false, error: '当前暂无成员共享音频。' }); }, 8000);
  },
  /** 玩家：浏览器挡住了自动播放，点一下 */
  resume(): void { void play(); },
  setVolume(v: number): void {
    const volume = Math.max(0, Math.min(1, v));
    if (audio) audio.volume = volume;
    try { localStorage.setItem(VOL_KEY, String(volume)); } catch { /* 无痕模式之类 */ }
    set({ volume });
  },
  setMuted(muted: boolean): void {
    if (audio) audio.muted = muted;
    set({ muted });
  },
  clearError(): void { set({ error: null }); },
};

export function useMusic(): MusicUi {
  return useSyncExternalStore((l) => { subs.add(l); return () => subs.delete(l); }, () => ui);
}

// 关页面：告诉玩家别等了
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => { if (local) music.stop(); });
