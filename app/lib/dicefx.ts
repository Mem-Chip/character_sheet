/**
 * 3D 掷骰动画的接入层（动画本身在 ./dice3d，外包写的独立模块）。
 *
 * - 结果从来不由动画决定：引擎 / 服务器先掷好，这里只是把「掷了什么、各是几」交给 dice3d 去演。
 * - 播什么：战斗事务 tape 里新出现的、由引擎掷的骰子（source = engine；手填的实体骰不播），
 *   以及指令框的 /r（/pr 只给本人播）。玩家看不到怪物的骰子（和日志一样保密）。
 * - 种子按「遭遇 + 第几笔 + 第几次掷」算，各端滚法一样。物理参数（会改变滚法）在战役遭遇里由 DM 设、存在遭遇上，
 *   大家共用；本地遭遇存在本机。
 * - 骰子颜色每人一种：战役里存在遭遇上（别人看到的也是这个颜色），本地存在本机。
 * - 其余参数（镜头、灯光、外观、时长、播谁的）只影响自己的屏幕，存在本机。
 * - dice3d 连同 three.js 一起按需加载：第一次要播的时候才下载。
 */
import { useSyncExternalStore } from 'react';
import { describeRoll, type ChatRoll, type RolledExpr, type Session } from '../../src/combat';
import type { DiceOptions, DieSpec, RollRequest } from './dice3d';
import { DEFAULT_DICE_OPTIONS } from './dice3d/options';

export type DiceFxScope = 'all' | 'mine' | 'off';
const PREF_KEY = 'dnd2024-engine:dice3d';

export function diceFxScope(): DiceFxScope {
  try {
    const v = localStorage.getItem(PREF_KEY);
    return v === 'mine' || v === 'off' ? v : 'all';
  } catch { return 'all'; }
}
export function setDiceFxScope(v: DiceFxScope): void {
  try { localStorage.setItem(PREF_KEY, v); } catch { /* 无所谓 */ }
}

/** 骰子显示模式：3d = WebGL 物理 3D 骰子；lite = 零 WebGL 开销的 2D 轻量结果条 */
export type DiceFxStyle = '3d' | 'lite';
const STYLE_KEY = 'dnd2024-engine:dice3d:style';
export function diceFxStyle(): DiceFxStyle {
  try { return localStorage.getItem(STYLE_KEY) === 'lite' ? 'lite' : '3d'; } catch { return '3d'; }
}
export function setDiceFxStyle(v: DiceFxStyle): void {
  try { localStorage.setItem(STYLE_KEY, v); } catch { /* 无所谓 */ }
}

/** 别人的暗骰（/pr、DM 的暗骰、怪物的骰子）在我这里怎么显示：空白骰子（看得到在掷，看不到点数）/ 不显示 */
export type DarkShow = 'blank' | 'none';
const DARK_KEY = 'dnd2024-engine:dice3d:dark';
export function diceDarkShow(): DarkShow {
  try { return localStorage.getItem(DARK_KEY) === 'none' ? 'none' : 'blank'; } catch { return 'blank'; }
}
export function setDiceDarkShow(v: DarkShow): void {
  try { localStorage.setItem(DARK_KEY, v); } catch { /* 无所谓 */ }
}
/** 把骰子换成空白的（面上不印数字） */
const blankOf = (dice: DieSpec[]): DieSpec[] => dice.map(({ faces, color, dropped }) => ({ faces, color, dropped, blank: true }));

/** 会改变滚法的物理参数（各端必须一样，否则同一个种子滚法不同）；没给的用默认 */
export interface DicePhysics { tableWidth?: number; tableDepth?: number; tableGrow?: boolean; dieScale?: number; layFlat?: boolean }
export const PHYS_KEYS = ['tableWidth', 'tableDepth', 'tableGrow', 'dieScale', 'layFlat'] as const;

/** 只影响自己屏幕的参数（dice3d 的 DiceOptions 去掉物理、主题；maxDice 不影响同步，也算个人的） */
export type DiceLocal = Omit<DiceOptions, 'physics' | 'theme'> & { physics?: { maxDice?: number } };
const LOCAL_KEY = 'dnd2024-engine:dice3d:opts';
const PHYS_KEY = 'dnd2024-engine:dice3d:phys';
const COLOR_KEY = 'dnd2024-engine:dice3d:color';
const readJson = <T,>(k: string, d: T): T => { try { return JSON.parse(localStorage.getItem(k) || 'null') ?? d; } catch { return d; } };
const writeJson = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 无所谓 */ } };

export const diceLocal = (): DiceLocal => readJson<DiceLocal>(LOCAL_KEY, {});
export function setDiceLocal(v: DiceLocal): void {
  writeJson(LOCAL_KEY, v);
  if (mod) void mod.then((m) => m.configureDice(localFull(v)));
}
/** 本地遭遇用的物理参数 */
export const diceLocalPhys = (): DicePhysics => readJson<DicePhysics>(PHYS_KEY, {});
export const setDiceLocalPhys = (v: DicePhysics): void => writeJson(PHYS_KEY, v);
/** 本地遭遇里自己的骰子颜色 */
export const diceLocalColor = (): string | null => readJson<string | null>(COLOR_KEY, null);
export const setDiceLocalColor = (v: string | null): void => writeJson(COLOR_KEY, v);

/** 个人参数叠在默认值上（清空的项要能退回默认，所以每次给全） */
function localFull(v: DiceLocal): DiceOptions {
  const d = DEFAULT_DICE_OPTIONS;
  return {
    camera: { ...d.camera, ...v.camera },
    // shadowOpacity 默认是 null（按主题），dice3d 认 null
    lighting: { ...d.lighting, ...v.lighting } as DiceOptions['lighting'],
    look: { ...d.look, ...v.look },
    timing: { ...d.timing, ...v.timing },
    physics: { maxDice: v.physics?.maxDice ?? d.physics.maxDice },
  };
}

type Mod = typeof import('./dice3d');
let mod: Promise<Mod> | null = null;
let loadedMod: Mod | null = null;
let applied = '';
/** 自动整页刷新过没有（每个标签页只自动刷一次，避免死循环） */
const RELOAD_KEY = 'dnd2024-engine:dice3d:reloaded';
function load(): Promise<Mod> {
  if (!mod) {
    mod = import('./dice3d')
      .then((m) => {
        loadedMod = m;
        m.mountDice(document.body, { ...localFull(diceLocal()), theme: themeNow() });
        // 跟着页面的深浅色走
        new MutationObserver(() => m.configureDice({ theme: themeNow() })).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
        return m;
      })
      .catch((err: unknown) => {
        // ⚠️ 别把失败的 promise 缓存住：以前这里一失败就永久静默（掷骰什么都不播，也没有任何提示）
        mod = null;
        loadedMod = null;
        console.warn('[3D 骰子] 加载失败：', err);
        // 部署换了文件名、浏览器还缓存着旧的主包时，这个动态分块会 404。
        // 自动整页刷新一次通常就好了；只自动刷一次，避免死循环。
        try {
          if (!sessionStorage.getItem(RELOAD_KEY)) {
            sessionStorage.setItem(RELOAD_KEY, '1');
            console.warn('[3D 骰子] 自动刷新一次页面再试');
            location.reload();
          } else {
            console.error('[3D 骰子] 模块加载失败，请尝试强制刷新页面（Ctrl+F5）。');
          }
        } catch { /* 无所谓 */ }
        throw err;
      });
  }
  return mod;
}

/** 提前把分块拉下来（战斗页一打开就调），关闭或轻量模式下不加载 WebGL/Three.js */
export function warmDice(): void {
  if (diceFxScope() === 'off' || diceFxStyle() === 'lite') return;
  void load().catch(() => { /* 上面的 catch 已经提示过了 */ });
}
const themeNow = (): 'light' | 'dark' => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');

/* ───── 提示条：正在掷什么（和动画一起出现、一起消失，可以手动关） ───── */
/** rolling：骰子还在滚，只写在干什么（title）；停稳后补上结果（result + detail）；lite 模式带骰面徽章 */
export interface DiceCaptionDie { faces: number; value?: number; dropped?: boolean; blank?: boolean; color?: string }
export interface DiceCaption { id: number; title: string; result?: string; detail?: string; settled: boolean; lite?: boolean; dice?: DiceCaptionDie[] }
let caption: DiceCaption | null = null;
let capSeq = 0;
const capSubs = new Set<() => void>();
export const diceCaption = () => caption;
export const subscribeCaption = (f: () => void) => { capSubs.add(f); return () => { capSubs.delete(f); }; };
const setCaption = (c: DiceCaption | null) => { caption = c; for (const f of capSubs) f(); };
export const closeCaption = () => { skipLite?.(); setCaption(null); };

/* ───── 日志等骰子：按事件下标精细压住还在滚的那段结果，前一次停稳立刻先上屏 ───── */
/** 还没停稳的战斗掷骰：每条记录一个正在滚的 (事务下标, 起始事件下标) */
interface TxHoldToken { tx: number; ev: number }
let holdTokens = new Set<TxHoldToken>();
let holdChat = new Set<string>();
export interface DiceHold {
  /** 最早一笔仍有骰子在滚的事务下标（null = 全部已停稳） */
  tx: number | null;
  /** 每笔正在滚的事务当前最早被压住的事件下标（0..minEv-1 已经停稳可直接写入日志） */
  txEv: ReadonlyMap<number, number>;
  chat: ReadonlySet<string>;
}
let hold: DiceHold = { tx: null, txEv: new Map(), chat: holdChat };
const holdSubs = new Set<() => void>();
function holdChanged(): void {
  const txEv = new Map<number, number>();
  let minTx: number | null = null;
  for (const t of holdTokens) {
    if (minTx === null || t.tx < minTx) minTx = t.tx;
    const prev = txEv.get(t.tx);
    if (prev === undefined || t.ev < prev) txEv.set(t.tx, t.ev);
  }
  hold = { tx: minTx, txEv, chat: new Set(holdChat) };
  for (const f of holdSubs) f();
}
/** 计算第 txIndex 笔事务当前被掷骰动画压住的起始事件下标（null = 全部可显示；k = 0..k-1 已停稳先显示，k 及之后显示「掷骰中…」） */
export function heldEventFloor(h: DiceHold, txIndex: number): number | null {
  if (h.tx === null || txIndex < h.tx) return null;
  if (txIndex > h.tx) return 0;
  return h.txEv.get(txIndex) ?? 0;
}
/** 日志 / 决策弹窗用：当前哪些事务的哪一段还在等骰子停稳 */
export function useDiceHold(): DiceHold {
  return useSyncExternalStore((l) => { holdSubs.add(l); return () => holdSubs.delete(l); }, () => hold);
}
type HoldKey = { tx: number; ev?: number } | { chat: string };
/**
 * 挂上一次等待，返回放开的函数（只放一次）和「轮到它播了」的函数。
 * 保险：轮到它之后最多再等 15 秒（动画卡住也不至于一直藏着）；还在排队时最多等 2 分钟（加载卡住）。
 * ⚠️ 15 秒不能从排队时算起：一笔里掷好几次骰（攻击 + 伤害、多次攻击）时，后面那次还没播就超时了，
 *   日志会在最后一次骰子刚扔出去时就出结果。
 */
function holdOn(k: HoldKey): { release: () => void; started: () => void } {
  let token: TxHoldToken | null = null;
  if ('tx' in k) {
    token = { tx: k.tx, ev: k.ev ?? 0 };
    holdTokens.add(token);
  } else {
    holdChat.add(k.chat);
  }
  holdChanged();
  let done = false;
  const release = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (token) holdTokens.delete(token);
    else if ('chat' in k) holdChat.delete(k.chat);
    holdChanged();
  };
  let timer = setTimeout(release, 120_000);
  const started = () => { if (done) return; clearTimeout(timer); timer = setTimeout(release, 15_000); };
  return { release, started };
}
/** 换了遭遇：之前的等待都不算了 */
function clearHold(): void {
  if (!holdTokens.size && !holdChat.size) return;
  holdTokens = new Set();
  holdChat = new Set();
  holdChanged();
}

let chain: Promise<void> = Promise.resolve();
let inFlight = 0;
let activeBatch: string | null = null;
let skipLite: (() => void) | null = null;

/** 跳过当前正在播放的 3D 或轻量 2D 掷骰动画 */
export function skipDiceFx(): void {
  loadedMod?.skipDice();
  skipLite?.();
}

function batchOf(k?: HoldKey): string {
  if (!k) return 'preview';
  return 'tx' in k ? `tx:${k.tx}` : `chat:${k.chat}`;
}

/** 轻量 2D 模式：完全不加载 WebGL/Three.js，短暂滚动提示后立刻展示骰面并释放日志 */
function playLite(req: RollRequest): Promise<void> {
  return new Promise((resolve) => {
    const loc = diceLocal().timing;
    const rollMs = Math.min(420, Math.max(120, Math.round((loc?.maxRollMs ?? 1400) * 0.2)));
    const holdMs = Math.min(1400, Math.max(200, loc?.holdMs ?? 700));
    let settled = false;
    let finished = false;
    let t1: ReturnType<typeof setTimeout> | null = null;
    let t2: ReturnType<typeof setTimeout> | null = null;
    const done = () => {
      if (finished) return;
      finished = true;
      if (t1) clearTimeout(t1);
      if (t2) clearTimeout(t2);
      if (skipLite === skip) skipLite = null;
      if (!settled) { settled = true; req.onSettle?.(); }
      resolve();
    };
    const skip = () => {
      if (!settled) {
        if (t1) clearTimeout(t1);
        settled = true;
        req.onSettle?.();
        t2 = setTimeout(done, Math.min(250, holdMs));
      } else {
        done();
      }
    };
    skipLite = skip;
    t1 = setTimeout(() => {
      settled = true;
      req.onSettle?.();
      t2 = setTimeout(done, holdMs);
    }, rollMs);
  });
}

/** 排队播；轮到这一次时换上它的提示条，播完收起。hold：日志里哪一笔要等它停稳 */
function play(req: RollRequest, physics?: DicePhysics, cap?: { title: string; result?: string; detail?: string }, holdKey?: HoldKey): Promise<void> {
  if (!req.dice.length) return Promise.resolve();
  const { release, started } = holdKey ? holdOn(holdKey) : { release: () => {}, started: () => {} };
  const batch = batchOf(holdKey);
  inFlight++;
  // 防堆积：新事务的骰子到来，或队列里已有 3 组以上待播时，立刻快进当前正在滚的旧动画
  if (inFlight > 1 && ((activeBatch && activeBatch !== batch) || inFlight > 3)) {
    skipDiceFx();
  }
  const job = chain.then(async () => {
    started();
    activeBatch = batch;
    const lite = diceFxStyle() === 'lite';
    const diceChips: DiceCaptionDie[] | undefined = lite
      ? req.dice.slice(0, 24).map((d) => ({ faces: d.faces, value: d.value, dropped: d.dropped, blank: d.blank, color: d.color }))
      : undefined;
    const c: DiceCaption | null = cap || lite
      ? { id: ++capSeq, title: cap?.title ?? '掷骰', result: cap?.result, detail: cap?.detail, settled: false, ...(lite ? { lite: true, dice: diceChips } : {}) }
      : null;
    setCaption(c);
    const onSettle = () => { release(); if (c && caption?.id === c.id) setCaption({ ...c, settled: true }); };
    try {
      if (lite) await playLite({ ...req, onSettle });
      else await playNow({ ...req, onSettle }, physics);
    } finally {
      inFlight = Math.max(0, inFlight - 1);
      if (inFlight === 0) activeBatch = null;
      release();
      if (c && caption?.id === c.id) setCaption(null);
    }
  });
  chain = job.catch(() => {});
  return job;
}

async function playNow(req: RollRequest, physics?: DicePhysics): Promise<void> {
  const m = await load();
  const key = JSON.stringify(physics ?? {});
  if (key !== applied) {
    applied = key;
    // 没设的回到默认（DM 清掉某项时要能退回去）
    const d = m.DEFAULT_DICE_OPTIONS.physics;
    m.configureDice({ physics: { ...d, ...(physics ?? {}), maxDice: diceLocal().physics?.maxDice ?? d.maxDice } });
  }
  await m.rollDice(req);
}

/** 字符串 → 32 位种子 */
function seedOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** 每个人一种颜色：自己选的优先，没选按用户 id 挑一个 */
const COLORS = ['#4f5bd5', '#2f8f5b', '#c0392b', '#b7791f', '#7b4bb7', '#1f7a99', '#b0436e', '#5c6b2f'];
export const diceColor = (user: number | 'dm' | null | undefined, chosen?: Record<string, string>): string =>
  (user != null && chosen?.[user]) || (typeof user === 'number' && user ? COLORS[user % COLORS.length] : COLORS[0]);

/** 设置界面的「试掷一下」 */
export function previewDice(color: string, physics?: DicePhysics): void {
  const r = (n: number) => 1 + Math.floor(Math.random() * n);
  void play({ dice: [{ faces: 20, value: r(20), color }, { faces: 20, value: r(20), color, dropped: true }, { faces: 6, value: r(6), color }, { faces: 8, value: r(8), color }] }, physics, { title: '试掷' });
}

const SUPPORTED = new Set([4, 6, 8, 10, 12, 20, 100]);

/** 指令框掷的一个表达式 → 骰子（没被取的变暗；d2、d3 这类没有模型的不播） */
function diceOfExpr(r: RolledExpr, color: string): DieSpec[] {
  const out: DieSpec[] = [];
  for (const t of r.terms) {
    const faces = /^-?[ad]d20$/i.test(t.text) ? 20 : Number(/d(\d+)/i.exec(t.text)?.[1] ?? 0);
    if (!SUPPORTED.has(faces)) continue;
    t.faces.forEach((v, i) => out.push({ faces: faces as DieSpec['faces'], value: v, dropped: t.dropped.includes(i), color }));
  }
  return out;
}

/* ───── 指令框 ───── */
const seenChat = new Set<string>();
let chatPrimed = '';

/**
 * 新出现的 /r 播一下。换了遭遇（或第一次打开）只记下已有的，不补播历史。
 * 调用方要保证这时候拿到的是完整的记录（战役遭遇：服务器的状态到了之后再调）。
 */
export function scanChat(encounter: string, chat: ReadonlyArray<ChatRoll>, me: number, physics?: DicePhysics, colors?: Record<string, string>): void {
  if (chatPrimed !== encounter) { chatPrimed = encounter; clearHold(); for (const c of chat) seenChat.add(c.id); return; }
  const scope = diceFxScope();
  for (const c of chat) {
    if (seenChat.has(c.id)) continue;
    seenChat.add(c.id);
    if (scope === 'off' || !c.results.length) continue;
    const mine = c.by === me;
    if (scope === 'mine' && !mine) continue;
    const color = diceColor(c.by, colors);
    const dice = c.results.flatMap((r) => diceOfExpr(r, color));
    // 别人的 /pr：空白骰子（或者不显示）
    if (c.private && !mine) {
      if (diceDarkShow() === 'none') continue;
      void play({ dice: blankOf(dice), seed: seedOf('chat:' + c.id) }, physics, { title: `${c.byName} 暗骰` }, { chat: c.id });
      continue;
    }
    void play({ dice, seed: seedOf('chat:' + c.id) }, physics, {
      title: `${c.byName} 掷骰${c.note ? `：${c.note}` : ''}`,
      result: c.results.map((r) => r.total).join('，'),
      detail: c.results.map((r) => describeRoll(r).replace(/~(\d+)~/g, '($1)')).join('\n'),
    }, { chat: c.id });
  }
}

/* ───── 战斗事务 ───── */
const seenTape = new Set<string>();
let tapePrimed = '';
/** 上次扫的时候有哪几笔（编号 + 命令）、其中结算完的有几笔 */
let seenTx = new Set<string>();
let seenDone = 0;

export interface TapeCtx {
  /** 遭遇 id（种子用；换了遭遇重新开始记） */
  encounter: string;
  physics?: DicePhysics;
  /** 这笔事务是谁的（命令针对的参与者） */
  subject: (cmd: unknown) => string | null;
  /** 我能不能看这个人的骰子（玩家看不到怪物的） */
  visible: (id: string | null) => boolean;
  /** 这一次在我这里是不是暗骰（显示空白骰子）：DM 选了暗骰掷、或者是怪物的骰子而 DM 没开明骰 */
  dark: (who: string | null, entry: { dark?: boolean }) => boolean;
  mine: (id: string | null) => boolean;
  color: (id: string | null) => string;
  label: (cmd: unknown) => string;
  /** 这次掷骰对应的那行日志（标题 + 掷骰明细）；找不到返回 null */
  line?: (events: ReadonlyArray<unknown>, from: number) => { title: string; result?: string; detail?: string } | null;
}

/** 扫一遍事务（含正在等待决定的那笔）：tape 里新出现的、引擎掷的骰子播一下 */
export function scanTape(s: Session, ctx: TapeCtx): void {
  const txs: Array<{ events?: ReadonlyArray<unknown>; input: { cmd: unknown; tape: Array<{ sig: string; faces: number[][]; source: string; ev?: number; dark?: boolean } | undefined> } }> = [...s.transactions];
  const p = (s as unknown as { pending?: { input?: (typeof txs)[number]['input']; preview?: ReadonlyArray<unknown> } | null }).pending;
  if (p?.input) txs.push({ input: p.input, events: p.preview });
  // 每笔事务按「第几笔 + 命令」认：服务器重启（新代码）或 DM 更新规则时整场重算，结算路径一变就从那里往后重掷，
  // 骰面全变了 —— 但那还是原来那几笔，不该重播。所以只播「新追加的」和「撤销后换了命令的」那几笔里没播过的骰子
  const ids = txs.map((t, ti) => `${ctx.encounter}|${ti}|${JSON.stringify(t.input.cmd)}`);
  const keys: Array<{ key: string; tx: number; i: number }> = [];
  txs.forEach((t, ti) => t.input.tape.forEach((e, i) => { if (e) keys.push({ key: `${ids[ti]}|${i}`, tx: ti, i }); }));
  const known = new Set(ids);
  // 换了遭遇（或第一次打开）：只记下，不补播
  if (tapePrimed !== ctx.encounter) { tapePrimed = ctx.encounter; clearHold(); seenTape.clear(); seenTx = known; seenDone = s.transactions.length; for (const k of keys) seenTape.add(k.key); return; }
  const old = seenTx, oldDone = seenDone;
  seenTx = known;
  seenDone = s.transactions.length;
  // 撤掉了的那几笔忘掉（撤销后原样再做一次也要播）
  for (const k of seenTape) if (!known.has(k.slice(0, k.lastIndexOf('|')))) seenTape.delete(k);
  const scope = diceFxScope();
  for (const k of keys) {
    if (seenTape.has(k.key)) continue;
    seenTape.add(k.key);
    // 上次就已经结算完的那笔：重算出来的骰子，不播（上次还在等决定的那笔照播：做完决定后才掷的骰子）
    if (old.has(ids[k.tx]) && k.tx < oldDone) continue;
    const t = txs[k.tx].input;
    const e = t.tape[k.i]!;
    if (scope === 'off' || e.source !== 'engine') continue;
    const who = ctx.subject(t.cmd);
    if (!ctx.visible(who) || (scope === 'mine' && !ctx.mine(who))) continue;
    const dark = ctx.dark(who, e);
    if (dark && diceDarkShow() === 'none') continue;
    const color = ctx.color(who);
    // sig：2d20、1d8+2d6 …… 和 faces 一一对应
    const reqs = e.sig.split('+').map((x) => Number(x.split('d')[1]));
    const dice: DieSpec[] = [];
    e.faces.forEach((vals, j) => {
      const faces = reqs[j];
      if (SUPPORTED.has(faces)) for (const v of vals) dice.push({ faces: faces as DieSpec['faces'], value: v, color });
    });
    if (dark) {
      void play({ dice: blankOf(dice), seed: seedOf(`${ctx.encounter}|${k.tx}|${k.i}`) }, ctx.physics, { title: `${ctx.label(t.cmd)}（暗骰）` }, { tx: k.tx, ev: e.ev });
      continue;
    }
    const ev = txs[k.tx].events;
    const detail = ev && e.ev != null && ctx.line ? ctx.line(ev, e.ev) : null;
    void play({ dice, seed: seedOf(`${ctx.encounter}|${k.tx}|${k.i}`) }, ctx.physics, detail ?? { title: ctx.label(t.cmd) }, { tx: k.tx, ev: e.ev });
  }
}
