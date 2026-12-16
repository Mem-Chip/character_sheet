/**
 * 战斗页的状态：一场遭遇（Session）+ 页面上的选择。存 localStorage。
 *
 * 存的是 Session 的存档（起点 + 每笔事务的命令、骰面、回答、裁定），读档时重跑一遍，
 * 所以刷新页面、等待中的决定、撤销历史都不丢。
 */
import { condName } from './conditions';
import { useSyncExternalStore } from 'react';
import { carriedEffectsOf, combatantFromSheet, viewFromSheet } from '../../src/bridge/from-sheet';
import { applyPending, liveEditCommands, pendingOf, type CardPending } from '../../src/bridge/pending';
import {
  Session, createEncounter, defaultDiceMode, diceSourceFor, footprint, gridSpatial, measureOf, makeCombatant, makeView, chatEntry, physicalDice, type ChatRoll,
  type Area, type Positions,
  type Command, type DispatchResult, type EngineCtx, type OverridePatch, type SessionSave, type TxInput, type ViewInit,
} from '../../src/combat';
import { RULE_FILES } from '../../src/bridge/rule-files';
import { RuleBook, encounterLayers, type HouseRule } from '../../src/combat';
import { api } from './api';
import { music } from './music';
import { applyLocalRules, onLibraryChange, tagCampaign } from './library';
import type { Tpl } from './area';
import { setDiceLocalColor, setDiceLocalPhys, type DicePhysics } from './dicefx';
import type { Engine } from './engine';
import { actions as cardActions, getApp, notice as cardNotice, setEncounterHooks, stripDerived } from './store';
import { loadEngine } from './engine';
import { pull as pullCards } from './sync';

const KEY = 'dnd2024-engine:combat';

export type { DiceMode } from '../../src/combat';
import type { DiceMode } from '../../src/combat';
import { keyByName } from '../../src/keys';

export interface CombatUi {
  session: Session | null;
  /** 每次变化 +1（Session 是可变对象，界面靠它知道要重画） */
  version: number;
  /** 参与者 id → 卡片库里的卡 id（写回人物卡用） */
  links: Record<string, string>;
  /** 骰子来源：按控制者（'*' = 默认） */
  dice: Record<string, DiceMode>;
  selected: string | null;
  /** Shift 多选的那些（批量 /heal /damage /temphp /cond 用；不含 selected 自己） */
  manySel: string[];
  targets: string[];
  /** 选目标模式：点了一个要目标的动作之后，点棋子 / 先攻条里的人把他加进来，最后确认 */
  aim: Aim | null;
  /** 传送模式：点了「传送…」之后，下一次点地图上的格子就把他放到那里（Esc 取消） */
  tp: { id: string; maxFt: number | null } | null;
  /** 荒野形态 / 寻获魔宠：选一个野兽数据卡后再执行动作 */
  formPick: FormPick | null;
  /** 手动给某个参与者加召唤物 / 伙伴 */
  summonFor: string | null;
  /** 日志回放：查看第几笔事务之后的状态（0 = 起点，null = 实时） */
  replay: number | null;
  /** 本地遭遇的指令框掷骰（战役遭遇的在 remote.chat） */
  chat: ChatRoll[];
  toast: { text: string; tone: 'danger' | 'ok' } | null;
  /** 战役遭遇（在服务器上跑）：本地的 session 只是镜像，所有操作发给服务器 */
  remote: Remote | null;
  /** 本地遭遇已归档：变化已经写进人物卡，只剩回放（战役遭遇的在 remote.archived） */
  archived: boolean;
}

export interface FormPick {
  actor: string;
  kind: 'wildshape' | 'familiar';
  name: string;
  cmd: Extract<Command, { type: 'useAction' }>;
}

export interface Aim {
  actor: string;
  /** 动作引用（useAction 的 action）；manual = 手动施放的法术名 */
  ref: string;
  name: string;
  /** 最多几个（null = 不限） */
  max: number | null;
  /** 能不能重复选同一个（魔法飞弹） */
  repeat: boolean;
  picks: string[];
  /** 确认时发出去的命令（targets 那一项由 picks 填） */
  cmd: Command;
  /** 射程（尺）：地图上量得出距离时，超出的点不进来；null = 不查 */
  range: number | null;
  /** 范围法术：在地图上放模板，圈里的人自动选中；self = 从施法者身上出发 */
  area?: { area: Area; self: boolean };
  /** 范围定下来的格子和形状（留下区域的法术要用） */
  placed?: { cells: string[]; tpl: Record<string, unknown>; origin?: { x: number; y: number } };
}

/** 标点 / 分享的测距（不存，广播完过几秒就淡出） */
export type Ping = { id: string; by: number; byName: string; at: number } & (
  | { kind: 'point'; x: number; y: number }
  | { kind: 'measure'; cells: Array<{ x: number; y: number }> }
);
export const PING_LIFE: Record<Ping['kind'], number> = { point: 4000, measure: 8000 };

export interface Remote {
  id: string;
  name: string;
  campaignId: string;
  role: 'dm' | 'player';
  me: number;
  /** 控制者 id → 用户 id */
  owners: Record<string, number>;
  /** 骰子来源（按控制者，服务器上存的） */
  dice: Record<string, DiceMode>;
  /** DM 藏起来的参与者 */
  hidden: string[];
  /** 玩家这边地图上看不见的参与者（迷雾、视线挡着；地图算好放这里，先攻条、列表、骰子跟着藏）。只在本地，不发服务器 */
  unseen?: string[];
  map: MapState;
  chat: ChatRoll[];
  /** DM 正在替这个控制者操作（这一笔里的决定归 DM） */
  actingAs: string | null;
  /** 3D 骰子的物理参数（DM 设，各端共用） */
  dicePhys: DicePhysics;
  /** 每个人的骰子颜色（用户 id / 'dm' → hex） */
  diceColors: Record<string, string>;
  /** 怪物的骰子在玩家那边显示点数（DM 设） */
  diceOpen: boolean;
  /** DM 在日志里转明 / 转暗过的掷骰（'r:事务:第几次 d20' / 'd:事务:第几次伤害' → true = 明骰） */
  reveal: Record<string, boolean>;
  /** 别人（和自己）的标点、分享的测距：过一会儿自己消失 */
  pings: Ping[];
  connected: boolean;
  /** 已归档：只剩回放 */
  archived?: boolean;
}

export interface Stroke { id: string; by: number; color: string; width: number; pts: number[] }
export interface MapImage { id: string; x: number; y: number; w: number; h: number }
export interface MapState {
  grid: { size: number; ox: number; oy: number; cols: number; rows: number; show: boolean; diagonal?: '5' | '5-10-5'; /** 自由移动：棋子不吸附格子，距离按直线量 */ free?: boolean; paper?: string; line?: string; cover?: 'center' | 'corners'; coverK?: number };
  /** 底图：一张张摆在地图上（世界坐标的位置、显示大小），先画的在下面；id 也是取图的 URL 参数 */
  bgs?: MapImage[];
  strokes: Stroke[];
  /** 棋子：格子坐标；z = 离地高度（尺，没有 = 在地面） */
  tokens: Record<string, { x: number; y: number; z?: number }>;
  /** 参与者 id → 自定义立绘头像 dataURL */
  avatars?: Record<string, string>;
  /** 测量用的形状（大家都看得到） */
  shapes?: Array<{ id: string; by: number; color: string; tpl: Tpl }>;
  /** 当前回合的人这一回合走过的格子；key = 轮次:先攻位置 */
  trail?: { id: string; key: string; cells: Array<{ x: number; y: number }> } | null;
  /** 战争迷雾：开着时，玩家只看得到揭开了的格子（"x,y"） */
  fog?: { on: boolean; open: string[] };
  /**
   * 按视线遮挡：开着时玩家只看得到自己角色看得见的地方（墙挡），看过的地方变暗留着（存在各人浏览器里），
   * 引擎的「能不能看见」也按墙自动答。epoch：DM「重置探索」时加一，各人的探索记录作废
   */
  vision?: { on: boolean; epoch?: number; explored?: Record<string, string[]> };
  /** 光照（开着视线才生效）：环境光 + 光源（id → 摆在地图上的 x / y，或带在参与者身上的 on；id 是 `on:<参与者>`） */
  light?: { ambient?: 'bright' | 'dim' | 'dark'; sources?: Record<string, { x?: number; y?: number; on?: string; bright: number; dim: number; name?: string }> };
  /** 自动算掩护（攻击、敏捷豁免） */
  cover?: boolean;
}
interface RemoteState {
  seq?: number;
  /** 开遭遇时抄进来的本团房规 */
  rules?: HouseRule[];
  /** 参战者各自的资料库（按加入顺序；靠后的盖前面） */
  ownerRules?: Array<{ name: string; rules: HouseRule[] }>;
  save: SessionSave; owners: Record<string, number>; cards: Record<string, string>; name: string; archived?: boolean;
  dice?: Record<string, DiceMode>; hidden?: string[]; map?: MapState; chat?: ChatRoll[]; actingAs?: string | null; dicePhys?: DicePhysics; diceColors?: Record<string, string>; diceOpen?: boolean; reveal?: Record<string, boolean>;
}
interface RemoteDelta {
  id: string;
  fromSeq: number;
  seq: number;
  fromTx: number;
  append: TxInput[];
  pending: TxInput | null;
  locked?: number;
  archived?: boolean;
  owners: Record<string, number>;
  cards: Record<string, string>;
  dice?: Record<string, DiceMode>;
  hidden?: string[];
  actingAs?: string | null;
  dicePhys?: DicePhysics;
  diceColors?: Record<string, string>;
  diceOpen?: boolean;
  reveal?: Record<string, boolean>;
  mapPatch?: { tokens: MapState['tokens']; trail: MapState['trail'] };
}

let ui: CombatUi = { session: null, version: 0, links: {}, dice: {}, selected: null, manySel: [], targets: [], aim: null, tp: null, formPick: null, summonFor: null, replay: null, chat: [], toast: null, remote: null, archived: false };
let engineRef: Engine | null = null;
let stream: EventSource | null = null;
let remoteSeq = -1;
let resyncing = false;
const listeners = new Set<() => void>();
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function set(next: Partial<CombatUi>, persistNow = true): void {
  ui = { ...ui, ...next, version: ui.version + 1 };
  if (persistNow) persist();
  for (const l of listeners) l();
  scheduleAutoWrite();
}

/* ───── 战斗 → 人物卡：挂账（CARD-LIVE.md）─────
 * 关联了人物卡的参与者，每次变化（含撤销、事后裁定）后把他在遭遇里的样子整份挂到卡上；卡面显示「卡 + 挂账」，归档时才写进卡。
 * 战役遭遇的挂账由服务器写、同步时带下来；这里也照样算一份放在本机，好让卡页面立刻跟上（不上传）。
 * 第一次看到某个参与者时只记下现状、不写 —— 打开一场旧遭遇不应该把卡上的血量改回去；卡上本来就挂着这场的，照常跟着走。 */
const lastLive = new Map<string, string>();
let autoTimer: ReturnType<typeof setTimeout> | undefined;

/** 这场遭遇在挂账里的名字 */
function encounterRef(): CardPending['encounter'] | null {
  const s = ui.session;
  if (!s) return null;
  return ui.remote ? { id: ui.remote.id, name: ui.remote.name, local: false } : { id: s.state.id, name: '本地遭遇', local: true };
}
function pendingFor(id: string): CardPending | null {
  const enc = encounterRef();
  return enc && ui.session ? pendingOf(ui.session.state, id, enc, ui.session.transactions.length) : null;
}
const pendingKeyOf = (p: CardPending | null) => JSON.stringify(p ? { ...p, atTx: 0 } : null);

function scheduleAutoWrite(): void {
  clearTimeout(autoTimer);
  autoTimer = setTimeout(autoWrite, 300);
}
function autoWrite(): void {
  const s = ui.session;
  const enc = encounterRef();
  if (!s || !enc || s.pending || ui.replay !== null || isArchived()) return;
  for (const [id, cardId] of Object.entries(ui.links)) {
    const card = getApp().cards[cardId];
    if (!card) continue;
    const p = pendingFor(id);
    // 同一张卡移出后又加了一次：旧的那个不在了，别把新的挂账清掉
    if (!p && Object.entries(ui.links).some(([o, k]) => o !== id && k === cardId && s.state.combatants[o])) continue;
    const k = `${enc.id}:${id}`;
    const now = pendingKeyOf(p);
    const prev = lastLive.get(k);
    lastLive.set(k, now);
    const mine = card.pending?.encounter.id === enc.id;
    if (prev === undefined && !mine) continue;
    if (prev === now) continue;
    if (!p) { if (mine) cardActions.setPending(cardId, null); continue; }
    // 卡挂在别的遭遇里（加进来之前就挂着）：不抢
    if (card.pending && !mine && heldOpen(card.pending)) continue;
    cardActions.setPending(cardId, p);
  }
}

/** 卡上挂着的这场遭遇还开着吗（本地遭遇只有一场：不是现在这场就是没了） */
function heldOpen(p: CardPending): boolean {
  if (p.encounter.local) return !ui.remote && p.encounter.id === ui.session?.state.id && !ui.archived;
  return true;   // 战役遭遇：服务器说了算（加人时它会拦）
}

const isArchived = () => (ui.remote ? !!ui.remote.archived : ui.archived);

/** 归档一个参与者：挂账写进卡，清掉挂账 */
function archiveOne(id: string, p: CardPending | null = pendingFor(id)): void {
  const cardId = ui.links[id];
  const card = cardId ? getApp().cards[cardId] : null;
  if (!card) return;
  if (p) cardActions.commitLive(cardId, (c) => applyPending(c, p));
  else if (card.pending?.encounter.id === encounterRef()?.id) cardActions.setPending(cardId, null);
}
/** 不归档：这场挂在卡上的挂账都丢掉 */
function dropPendings(): void {
  const enc = encounterRef();
  for (const cardId of new Set(Object.values(ui.links))) {
    const card = getApp().cards[cardId];
    if (card?.pending && card.pending.encounter.id === enc?.id) cardActions.setPending(cardId, null);
  }
}
/** 本机那场本地遭遇的 id（卡页面判断挂账是不是过时了）：战斗页没打开过时从存档里读 */
export function localEncounterId(): string | null {
  if (ui.session && !ui.remote) return ui.archived ? null : ui.session.state.id;
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    return saved?.archived ? null : saved?.save?.base?.id ?? null;
  } catch { return null; }
}
const newLocalId = () => `local-${Math.random().toString(36).slice(2, 10)}`;

let persistTimer: ReturnType<typeof setTimeout> | undefined;
let persistDirty = false;

/** 立即将本地遭遇状态落盘到 localStorage（页面卸载或切入战役遭遇前同步调用） */
export function flushCombatPersist(): void {
  if (persistTimer !== undefined) {
    clearTimeout(persistTimer);
    persistTimer = undefined;
  }
  if (!persistDirty) return;
  persistDirty = false;
  if (!ui.session || ui.remote) return;   // 战役遭遇存在服务器上
  try {
    localStorage.setItem(KEY, JSON.stringify({ save: ui.session.rawSave(), links: ui.links, dice: ui.dice, selected: ui.selected, targets: ui.targets, chat: ui.chat.slice(-100), archived: ui.archived }));
  } catch { /* 存不下：这次会话照常用 */ }
}

function persist(): void {
  if (!ui.session || ui.remote) return;   // 战役遭遇存在服务器上
  persistDirty = true;
  clearTimeout(persistTimer);
  persistTimer = setTimeout(flushCombatPersist, 300);
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', flushCombatPersist);
  window.addEventListener('pagehide', flushCombatPersist);
}

export function useCombat(): CombatUi {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => ui);
}

function ctxFor(engine: Engine): EngineCtx {
  return {
    rules: engine.rules,
    // 读档重跑时磁带里有骰面，不会走到这里；只有新掷的骰子按当前设置取来源。
    // 战役遭遇：骰子只由服务器掷。服务器那边正停着等骰面时，本地重放也必须停在同一处，不能自己补一颗
    // 战役遭遇：客户端从不自己掷（骰面都在服务器的磁带里）；没掷的就停下来等。
    // 停下来的样子要和服务器一致：按这个人的骰子设置（DM 代操作或绑定 DM 时按 DM 的），实体骰 → 填骰面，其余 → 确认
    diceFor: (user) => {
      const r = ui.remote;
      if (!r) return diceSourceFor(ui.dice[user] ?? ui.dice['*'] ?? defaultDiceMode(user));
      const who = r.actingAs === user || r.owners[user] == null ? 'dm' : user;
      const mode = r.dice[user] ?? r.dice[who] ?? r.dice['*'] ?? defaultDiceMode(who);
      return mode === 'physical' ? physicalDice : { id: 'confirm', roll: () => null };
    },
  };
}

/**
 * 本地遭遇跟着我的资料库走：库里的战斗数据改了（写了自制法术的数据、改了家规），
 * 换上新规则书、整场按它重放（和战役遭遇的「更新规则」一样），不用刷新页面。
 * 正停在等人回答的决定上时先不换（重放会把这一步丢掉），下次库变了再换。
 */
let libraryWatch: (() => void) | null = null;
function watchLibrary(engine: Engine): void {
  if (libraryWatch) return;
  libraryWatch = onLibraryChange(() => {
    const s = ui.session;
    if (ui.remote || !s || s.pending) return;
    if (!applyLocalRules(engine, true)) return;
    try {
      set({ session: Session.restore(s.save(), ctxFor(engine)) }, false);
    } catch (e) {
      console.warn('资料库的新规则让本地遭遇重放失败，先用原来的', e);
    }
  });
}

export function initCombat(engine: Engine): void {
  engineRef = engine;
  watchLibrary(engine);
  if (ui.session) return;
  // 本地遭遇：规则书 = 官方 + 我自己的资料库（战役遭遇由服务器发快照，不走这里）
  if (!ui.remote) applyLocalRules(engine);
  let saved: { save: SessionSave; links?: Record<string, string>; dice?: Record<string, DiceMode>; selected?: string | null; targets?: string[]; chat?: ChatRoll[]; archived?: boolean } | null = null;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) saved = JSON.parse(raw);
  } catch { /* 坏了就开新遭遇 */ }
  if (saved?.save) {
    ui = { ...ui, links: saved.links ?? {}, dice: legacyDice(saved.dice), chat: saved.chat ?? [], selected: saved.selected ?? null, targets: saved.targets ?? [], archived: !!saved.archived };
    try {
      set({ session: Session.restore(saved.save, ctxFor(engine)) }, false);
      return;
    } catch (e) {
      console.error('读档失败，开新遭遇', e);
    }
  }
  set({ session: new Session(createEncounter(newLocalId()), ctxFor(engine)), archived: false });
}

function toast(text: string, tone: 'danger' | 'ok' = 'danger'): void {
  clearTimeout(toastTimer);
  set({ toast: { text, tone } }, false);
  toastTimer = setTimeout(() => set({ toast: null }, false), 4200);
}

function after(r: DispatchResult): DispatchResult {
  if (r.status === 'rejected') toast(r.reason);
  const s = ui.session!;
  // 规则里说「传送 N 尺」的（`move` 节点的 teleport）：直接把地图切到「选落点」模式，拖那一下就是传送
  if (r.status !== 'rejected' && r.status !== 'pending') {
    for (const e of r.events) {
      const p = e.payload as { kind?: string; id?: string; maxFt?: number };
      if (e.type === 'note' && p.kind === 'teleport' && p.id) {
        combat.startTeleport(p.id, typeof p.maxFt === 'number' ? p.maxFt : null);
      }
    }
  }
  // 回合推进时，选中跟着当前行动者走
  const cur = s.state.round !== null ? s.state.order[s.state.turnIndex] : null;
  const selected = ui.selected && s.state.combatants[ui.selected] ? ui.selected : cur ?? Object.keys(s.state.combatants)[0] ?? null;
  set({ selected, targets: ui.targets.filter((t) => s.state.combatants[t]) });
  return r;
}

/** 战役遭遇：把操作发给服务器（结果通过 SSE 回来） */
function act(body: Record<string, unknown>): DispatchResult {
  const r = ui.remote!;
  api<{ status: string; reason?: string }>('POST', `encounters/${r.id}/act`, body)
    .then((x) => { if (x.status === 'rejected') toast(x.reason || '操作被拒绝'); }, (e: Error) => toast(e.message));
  return { status: 'done', events: [] };
}

/** 服务器推来的完整状态：在本地重放一遍用来画界面 */
/** 遭遇用的规则书：官方 + 这场抄进来的本团房规 + 参战者各自的资料库（同一组层共用一本）；离开遭遇换回本地那份。返回 true 表示规则书实例发生了切换 */
let bookKey = '';
function useEncounterRules(engine: Engine, camp: HouseRule[] | undefined, owners: Array<{ name: string; rules: HouseRule[] }> | undefined): boolean {
  const layers = encounterLayers(camp, owners);
  const k = layers.length ? JSON.stringify(layers) : '';
  if (k === bookKey && (k || engine.rules === engine.base)) return false;
  bookKey = k;
  engine.rules = k ? new RuleBook(RULE_FILES, layers) : engine.base;
  return true;
}

/** 增量失步时自动拉取一次全量快照自愈 */
function resyncRemote(encounterId: string): void {
  if (resyncing) return;
  resyncing = true;
  api<RemoteState>('GET', `encounters/${encounterId}`).then(
    (data) => {
      resyncing = false;
      if (ui.remote?.id === encounterId) applyRemote(data);
    },
    () => { resyncing = false; },
  );
}

function applyRemote(data: RemoteState): void {
  if (!ui.remote || !engineRef) return;
  if (data.seq != null && data.seq < remoteSeq && ui.session) return;
  const wasArchived = !!ui.remote.archived;
  const rulesChanged = useEncounterRules(engineRef, data.rules, data.ownerRules);
  const prevRemote = ui.remote;
  const nextRemote: Remote = {
    ...prevRemote, owners: data.owners, name: data.name, dice: data.dice ?? {}, hidden: data.hidden ?? [], map: data.map ?? prevRemote.map, chat: data.chat ?? prevRemote.chat, actingAs: data.actingAs ?? null, dicePhys: data.dicePhys ?? {}, diceColors: data.diceColors ?? {}, diceOpen: !!data.diceOpen, reveal: data.reveal ?? {}, connected: true, archived: !!data.archived,
  };
  // 先更新 ui.remote，确保 ctxFor(engineRef).diceFor 在重放期间读到最新的 actingAs / owners / dice
  ui = { ...ui, remote: nextRemote };
  try {
    let session: Session;
    if (ui.session && !rulesChanged) {
      const mode = ui.session.syncFrom(data.save);
      session = mode === 'base-mismatch' ? Session.restore(data.save, ctxFor(engineRef)) : ui.session;
    } else {
      session = Session.restore(data.save, ctxFor(engineRef));
    }
    if (data.seq != null) remoteSeq = data.seq;
    const st = session.state;
    const cur = st.round !== null ? st.order[st.turnIndex] : null;
    const selected = ui.selected && st.combatants[ui.selected] ? ui.selected : cur ?? Object.keys(st.combatants)[0] ?? null;
    set({ session, links: data.cards, selected, targets: ui.targets.filter((t) => st.combatants[t]), remote: nextRemote }, false);
    // 刚归档：卡已经在服务器上改好了，取回来
    if (data.archived && !wasArchived) void pullCards();
  } catch (e) {
    ui = { ...ui, remote: prevRemote };
    toast('同步遭遇失败：' + (e as Error).message);
  }
}

/** 增量同步：仅补跑新增事务和 pending，并局部更新地图棋子/轨迹（保留底图/画笔/迷雾/探索对象引用） */
function applyRemoteDelta(delta: RemoteDelta): void {
  if (!ui.remote || !engineRef || ui.remote.id !== delta.id) return;
  if (delta.seq <= remoteSeq) return;
  if (delta.fromSeq !== remoteSeq || !ui.session || delta.fromTx !== ui.session.transactions.length) {
    resyncRemote(ui.remote.id);
    return;
  }
  const prevRemote = ui.remote;
  const session = ui.session;
  const wasArchived = !!prevRemote.archived;
  const metaRemote: Remote = {
    ...prevRemote,
    owners: delta.owners,
    dice: delta.dice ?? {},
    hidden: delta.hidden ?? [],
    actingAs: delta.actingAs ?? null,
    dicePhys: delta.dicePhys ?? {},
    diceColors: delta.diceColors ?? {},
    diceOpen: !!delta.diceOpen,
    reveal: delta.reveal ?? {},
    connected: true,
    archived: !!delta.archived,
  };
  ui = { ...ui, remote: metaRemote };
  try {
    const ok = session.applyDelta({ fromTx: delta.fromTx, append: delta.append, pending: delta.pending, locked: delta.locked });
    if (!ok) {
      ui = { ...ui, remote: prevRemote };
      resyncRemote(prevRemote.id);
      return;
    }
    remoteSeq = delta.seq;
    const st = session.state;
    // 尽量保持 map 引用不变：如果棋子、轨迹、立绘都没变，MapView 几乎零重算
    let nextMap = prevRemote.map;
    let mapMutated = false;
    let nextTokens = prevRemote.map.tokens;
    let nextTrail = prevRemote.map.trail;
    if (delta.mapPatch) {
      if (JSON.stringify(delta.mapPatch.tokens) !== JSON.stringify(prevRemote.map.tokens)) {
        nextTokens = delta.mapPatch.tokens;
        mapMutated = true;
      }
      if (JSON.stringify(delta.mapPatch.trail ?? null) !== JSON.stringify(prevRemote.map.trail ?? null)) {
        nextTrail = delta.mapPatch.trail;
        mapMutated = true;
      }
    }
    let nextAvatars = prevRemote.map.avatars;
    if (nextAvatars) {
      let pruned = false;
      for (const id of Object.keys(nextAvatars)) {
        if (!st.combatants[id]) { pruned = true; break; }
      }
      if (pruned) {
        nextAvatars = Object.fromEntries(Object.entries(nextAvatars).filter(([id]) => !!st.combatants[id]));
        mapMutated = true;
      }
    }
    if (mapMutated) {
      nextMap = { ...prevRemote.map, tokens: nextTokens, trail: nextTrail, ...(nextAvatars ? { avatars: nextAvatars } : {}) };
    }
    const cur = st.round !== null ? st.order[st.turnIndex] : null;
    const selected = ui.selected && st.combatants[ui.selected] ? ui.selected : cur ?? Object.keys(st.combatants)[0] ?? null;
    set({ session: ui.session, links: delta.cards, selected, targets: ui.targets.filter((t) => st.combatants[t]), remote: { ...metaRemote, map: nextMap } }, false);
    if (delta.archived && !wasArchived) void pullCards();
  } catch {
    ui = { ...ui, remote: prevRemote };
    resyncRemote(prevRemote.id);
  }
}

/* ───── 遭遇在哪跑 ─────
 * 本地遭遇：引擎就在这台电脑上，命令直接进 Session。
 * 战役遭遇：命令发给服务器（act），结果从 SSE 推回来再重放（applyRemote）。
 * 发命令的地方只跟 host() 说话，不自己判断在哪跑；加一种操作时两边都得实现，编译器会盯着。
 * 只有战役遭遇才有的事（藏参与者、地图、标点、转明骰…）不在这里，它们各自写 `if (ui.remote) act(…)`。 */
interface Host {
  /** 发一条命令（界面上点的每一下） */
  dispatch(cmd: Command): DispatchResult;
  /**
   * 连着加几个参与者（几只怪、几个召唤物、一张卡）。extra 是跟着走的附注：
   * cardId = 这个参与者对应哪张人物卡、owner = 归谁、hidden = 先藏着。本地只用得上 cardId
   */
  add(cmds: Command[], extra?: { cardId?: string; owner?: number | null; hidden?: boolean }): void;
  decide(value: unknown): DispatchResult;
  cancelPending(): void;
  undo(n: number): void;
  rollbackTo(txCount: number): void;
  /** 重放最后一步：骰子照旧，关掉的可选能力重新问一遍 */
  redo(): DispatchResult;
  override(txIndex: number, patch: OverridePatch): DispatchResult;
  /** 事后重骰一颗骰子（日志里点骰子）：heroic = 用 who 的英雄激励，dm = DM 强制；value = 实体骰 / 3D 骰子报的点数 */
  rerollDie(txIndex: number, at: { tape: number; term: number; face: number }, o: { by: 'heroic' | 'dm'; who?: string; value?: number }): DispatchResult;
  reset(engine: Engine): void;
  /** 指令框里的一句话 / 一次掷骰 / 分享的条目：entry 是本地算好的那条，wire 是发给服务器的原话（服务器自己掷） */
  chat(entry: ChatRoll, wire: { text: string } | { term: ChatRoll['term'] }): void;
  setDice(user: string, mode: DiceMode | ''): void;
  setDicePhys(p: DicePhysics): void;
  setDiceColor(color: string): void;
}

const localHost: Host = {
  dispatch(cmd) {
    const s = ui.session!;
    const turnBefore = `${s.state.round}:${s.state.turnIndex}`;
    // 把带卡的人移出遭遇 = 只归档他一个
    const leaving = cmd.type === 'removeCombatant' && ui.links[cmd.id] ? pendingFor(cmd.id) : null;
    const r = s.dispatch(cmd);
    if (leaving && r.status === 'done' && cmd.type === 'removeCombatant') { archiveOne(cmd.id, leaving); lastLive.set(`${s.state.id}:${cmd.id}`, pendingKeyOf(null)); }
    if (r.status === 'done' && (cmd.type === 'startCombat' || cmd.type === 'nextTurn') && `${s.state.round}:${s.state.turnIndex}` !== turnBefore) {
      ui = { ...ui, selected: s.state.order[s.state.turnIndex] ?? ui.selected };
    }
    return after(r);
  },
  add(cmds, extra) {
    const s = ui.session!;
    for (const cmd of cmds) {
      const r = s.dispatch(cmd);
      if (r.status !== 'done') { after(r); return; }
      if (extra?.cardId && cmd.type === 'addCombatant') ui = { ...ui, links: { ...ui.links, [cmd.combatant.id]: extra.cardId } };
    }
    after({ status: 'done', events: [] });
  },
  decide: (value) => after(ui.session!.decide(value)),
  cancelPending() { ui.session!.cancelPending(); set({}); },
  undo(n) { ui.session!.undo(n); after({ status: 'done', events: [] }); },
  rollbackTo(txCount) { ui.session!.rollbackTo(txCount); after({ status: 'done', events: [] }); },
  redo: () => after(ui.session!.redoLast('all')),
  override: (txIndex, patch) => after(ui.session!.override(txIndex, patch)),
  rerollDie: (txIndex, at, o) => after(ui.session!.rerollDie(txIndex, at, o)),
  reset(engine) {
    if (!ui.archived) dropPendings();
    set({ session: new Session(createEncounter(newLocalId()), ctxFor(engine)), links: {}, selected: null, manySel: [], targets: [], formPick: null, summonFor: null, replay: null, archived: false });
  },
  chat(entry) { set({ chat: [...ui.chat, entry].slice(-100) }); },
  setDice(user, mode) {
    const dice = { ...ui.dice };
    if (mode) dice[user] = mode;
    else delete dice[user];
    set({ dice });
  },
  setDicePhys(p) { setDiceLocalPhys(p); set({}, false); },
  setDiceColor(color) { setDiceLocalColor(color || null); set({}, false); },
};

const remoteHost: Host = {
  dispatch: (cmd) => act({ op: 'dispatch', cmd }),
  add(cmds, extra) { for (const cmd of cmds) act({ op: 'dispatch', cmd, ...extra }); },
  decide: (value) => act({ op: 'decide', value }),
  cancelPending() { act({ op: 'cancelPending' }); },
  undo(n) { act({ op: 'undo', n }); },
  rollbackTo(txCount) { act({ op: 'undo', to: txCount }); },
  redo: () => act({ op: 'redo' }),
  override: (txIndex, patch) => act({ op: 'override', txIndex, patch }),
  rerollDie: (txIndex, at, o) => act({ op: 'rerollDie', txIndex, ...at, ...o }),
  reset() { act({ op: 'reset' }); },
  chat(_entry, wire) { act({ op: 'chat', ...wire }); },
  setDice(user, mode) { act({ op: 'setDice', user, mode }); },
  setDicePhys(p) { act({ op: 'dicePhys', ...p }); },
  setDiceColor(color) { act({ op: 'diceColor', color }); },
};

/** 已归档的遭遇：只剩回放。改东西的操作一律拦下（本地的「新遭遇」、指令框、骰子设置照常） */
function frozen(base: Host): Host {
  const no = (): DispatchResult => { toast('该遭遇已归档，仅可查看回放。'); return { status: 'rejected', reason: '已归档' }; };
  return { ...base, dispatch: no, add: () => { no(); }, decide: no, cancelPending: () => { no(); }, undo: () => { no(); }, rollbackTo: () => { no(); }, redo: no, override: no, rerollDie: no, reset: ui.remote ? () => { no(); } : base.reset };
}
const host = (): Host => {
  const h = ui.remote ? remoteHost : localHost;
  return isArchived() ? frozen(h) : h;
};

/** 上次进的战役遭遇（遭遇管理页的「继续」） */
const LAST_KEY = 'dnd2024-engine:lastEncounter';
export function lastEncounter(): string | null {
  try { return localStorage.getItem(LAST_KEY); } catch { return null; }
}

export const combat = {
  /** 进入一场战役遭遇 */
  async join(engine: Engine, encounterId: string): Promise<void> {
    flushCombatPersist();
    engineRef = engine;
    stream?.close();
    remoteSeq = -1;
    resyncing = false;
    const info = await api<RemoteState & { role: 'dm' | 'player'; me: number; campaignId: string; map: MapState }>('GET', `encounters/${encounterId}`);
    try { localStorage.setItem(LAST_KEY, encounterId); } catch { /* 无所谓 */ }
    ui = {
      ...ui, session: null, selected: null, manySel: [], targets: [],
      remote: { id: encounterId, name: info.name, campaignId: info.campaignId, role: info.role, me: info.me, owners: info.owners, dice: {}, hidden: [], map: info.map, chat: [], actingAs: null, pings: [], dicePhys: {}, diceColors: {}, diceOpen: false, reveal: {}, connected: false },
    };
    applyRemote(info);
    // peer：这条连接的编号，DM 共享音乐的握手按它点对点转发（music.ts）
    const peer = Math.random().toString(36).slice(2, 12);
    stream = new EventSource(new URL('api/', document.baseURI).pathname + `encounters/${encounterId}/stream?peer=${peer}`);
    stream.onopen = () => music.attach(encounterId, peer);   // 断线重连后也再问一次「有人在放音乐吗」
    stream.addEventListener('rtc', (ev) => music.onSignal(JSON.parse((ev as MessageEvent).data)));
    stream.addEventListener('state', (ev) => applyRemote(JSON.parse((ev as MessageEvent).data)));
    stream.addEventListener('delta', (ev) => applyRemoteDelta(JSON.parse((ev as MessageEvent).data)));
    stream.addEventListener('ping', (ev) => {
      if (!ui.remote) return;
      const p = { ...JSON.parse((ev as MessageEvent).data), at: Date.now() } as Ping;
      set({ remote: { ...ui.remote, pings: [...ui.remote.pings, p].slice(-20) } }, false);
      setTimeout(() => { if (ui.remote) set({ remote: { ...ui.remote, pings: ui.remote.pings.filter((x) => x.id !== p.id) } }, false); }, PING_LIFE[p.kind]);
    });
    stream.addEventListener('chat', (ev) => { if (ui.remote) set({ remote: { ...ui.remote, chat: [...ui.remote.chat, JSON.parse((ev as MessageEvent).data)].slice(-300) } }, false); });
    stream.addEventListener('map', (ev) => { if (ui.remote) set({ remote: { ...ui.remote, map: JSON.parse((ev as MessageEvent).data) } }, false); });
    stream.onerror = () => { if (ui.remote) set({ remote: { ...ui.remote, connected: false } }, false); };
  },
  /** 回到本地遭遇 */
  leave(engine: Engine): void {
    music.detach();
    stream?.close();
    stream = null;
    remoteSeq = -1;
    resyncing = false;
    useEncounterRules(engine, undefined, undefined);
    ui = { ...ui, session: null, remote: null, links: {}, selected: null, targets: [], aim: null, formPick: null, summonFor: null };
    initCombat(engine);
  },
  /** 这个参与者我能不能操作（本地遭遇：都能） */
  /** 地图上的棋子位置（战役遭遇才有地图） */
  positions(): Positions | null {
    const r = ui.remote, st = ui.session?.state;
    if (!r || !st) return null;
    const out: Positions = {};
    for (const [id, t] of Object.entries(r.map.tokens)) {
      const c = st.combatants[id];
      if (c) out[id] = { x: t.x, y: t.y, s: footprint(ui.session!.view(id).size), ...(t.z ? { z: t.z } : {}) };
    }
    return out;
  },
  /** 两个参与者之间多少尺（不在地图上 → null） */
  distance(a: string, b: string): number | null {
    const pos = combat.positions();
    if (!pos || !ui.session) return null;
    return gridSpatial(pos, ui.session.state, ui.remote ? measureOf(ui.remote.map.grid) : '5').distance(a, b);
  },
  canControl(combatantId: string | null): boolean {
    const r = ui.remote;
    if (!r || r.role === 'dm' || !combatantId) return true;
    const c = ui.session?.state.combatants[combatantId];
    return r.owners[c?.controller ?? combatantId] === r.me;
  },
  /** 等待中的决定是不是问我的（DM：没有归属非 DM 玩家的都问 DM；问玩家的 DM 可以代答或直接绑定接管） */
  isMyDecision(): boolean {
    const r = ui.remote;
    const p = ui.session?.pending;
    if (!p) return false;
    if (!r) return true;
    const owner = r.owners[p.decision.to];
    // DM 替玩家操作时，这一笔里问那个角色的事归 DM
    if (r.actingAs === p.decision.to) return r.role === 'dm';
    return r.role === 'dm' ? (owner === undefined || owner === r.me) : owner === r.me;
  },
  /** 玩家视角下藏起来的参与者（DM 和本地遭遇：没有） */
  isHidden(id: string | null | undefined): boolean {
    const r = ui.remote;
    return !!id && !!r && r.role !== 'dm' && (r.hidden.includes(id) || !!r.unseen?.includes(id));
  },
  /** 玩家视角下要保密的参与者：不是自己的、也不是队友（怪物、DM 的 NPC）—— 数值和骰子明细只给 DM 看 */
  isSecret(id: string | null | undefined): boolean {
    const r = ui.remote;
    if (!id || !r || r.role === 'dm') return false;
    const c = ui.session?.state.combatants[id];
    if (!c) return false;
    return c.side !== 'party' && r.owners[c.controller] !== r.me;
  },
  /** DM 藏 / 亮出一个参与者 */
  setHidden(id: string, hidden: boolean): void {
    if (ui.remote) act({ op: 'setHidden', id, hidden });
  },
  /** DM 更改角色的控制权（owner = null 表示绑定给 DM 常驻接管；owner = 用户 id 表示交还给该玩家） */
  setOwner(controller: string, owner: number | null): void {
    if (ui.remote) act({ op: 'setOwner', controller, owner });
  },
  /** 设置或清除参与者的棋子立绘（同时同步到战役地图与关联的本地人物卡） */
  setAvatar(id: string, dataUrl: string | null): void {
    const s = ui.session;
    const c = s?.state.combatants[id];
    if (c) {
      if (dataUrl) c.base.avatar = dataUrl;
      else delete c.base.avatar;
    }
    const cardId = ui.links[id];
    if (cardId && getApp().cards[cardId]) {
      cardActions.update(cardId, (ch) => {
        ch.profile = { ...(ch.profile || {}), portrait: dataUrl || '' };
      });
    }
    if (ui.remote) {
      combat.patchMap((m) => {
        m.avatars ??= {};
        if (dataUrl) m.avatars[id] = dataUrl;
        else delete m.avatars[id];
      });
      void combat.map({ action: 'avatar', id, dataUrl });
    } else {
      set({}, true);
    }
  },
  /** 地图操作（只在战役遭遇里） */
  map(body: Record<string, unknown>): Promise<boolean> {
    const r = ui.remote;
    if (!r) return Promise.resolve(false);
    return api<{ status: string; reason?: string }>('POST', `encounters/${r.id}/act`, { op: 'map', ...body })
      .then((x) => { if (x.status === 'rejected') toast(x.reason || '操作被拒绝'); return x.status !== 'rejected'; }, (e: Error) => { toast(e.message); return false; });
  },
  /** 标点 / 分享测距（发给所有人，包括自己，等广播回来再画） */
  ping(body: { kind: 'point'; x: number; y: number } | { kind: 'measure'; cells: Array<{ x: number; y: number }> }): void {
    const r = ui.remote;
    if (r) void api('POST', `encounters/${r.id}/act`, { op: 'ping', ...body }).catch((e: Error) => toast(e.message));
  },
  /** DM：3D 骰子的物理参数 */
  setDicePhys(p: DicePhysics): void {
    host().setDicePhys(p);
  },
  /** DM：怪物的骰子明骰 / 暗骰 */
  setDiceOpen(open: boolean): void {
    if (ui.remote) act({ op: 'diceOpen', open });
  },
  /**
   * 玩家那边这次掷骰是不是暗骰（看不到骰面和明细）：DM 在日志里转过的按转的；
   * 否则 DM 掷的时候选了暗骰、或者是怪物 / NPC 的（DM 没开明骰）就是暗的。key 见 RemoteUi.reveal
   */
  rollDark(key: string, roller: string | null, tapeDark: boolean): boolean {
    const r = ui.remote;
    if (!r) return false;
    const v = r.reveal[key];
    if (v != null) return !v;
    if (tapeDark) return true;
    const c = roller ? ui.session?.state.combatants[roller] : null;
    return !!c && c.side !== 'party' && r.owners[c.controller] == null && !r.diceOpen;
  },
  /** DM：日志里把一次掷骰转明 / 转暗；指令框掷的（chat id）掷的人自己也能改 */
  reveal(target: { key: string } | { chat: string }, open: boolean): void {
    if (ui.remote) act({ op: 'reveal', ...target, open });
  },
  /** 自己的骰子颜色（空 = 默认） */
  setDiceColor(color: string): void {
    host().setDiceColor(color);
  },
  /** 乐观更新地图（拖棋子、画线不用等服务器回来） */
  /** 地图算出来的「玩家看不见的」（MapView 调） */
  setUnseen(ids: string[]): void {
    const r = ui.remote;
    if (!r || r.role === 'dm') return;
    const prev = r.unseen ?? [];
    if (prev.length === ids.length && prev.every((id, i) => id === ids[i])) return;
    set({ remote: { ...r, unseen: ids } }, false);
  },
  patchMap(fn: (m: MapState) => void): void {
    if (!ui.remote) return;
    const map = structuredClone(ui.remote.map);
    fn(map);
    set({ remote: { ...ui.remote, map } }, false);
  },

  /** 离地高度（尺，0 = 落地）：先在本地改，服务器拒绝了就改回去 */
  setElevation(id: string, z: number): void {
    const prev = ui.remote?.map.tokens[id];
    if (!prev) return;
    const v = Math.max(-500, Math.min(5000, Math.round(z)));
    combat.patchMap((m) => { const t = m.tokens[id]; if (t) { if (v) t.z = v; else delete t.z; } });
    void combat.map({ action: 'elev', id, z: v }).then((ok) => {
      if (!ok) combat.patchMap((m) => { if (m.tokens[id]) m.tokens[id] = prev; });
    });
  },

  /** 进入传送模式：下一次点地图上的格子就把这个棋子放过去（不扣移动力、不引发借机攻击，服务器查距离） */
  startTeleport(id: string, maxFt: number | null = null): void {
    set({ tp: { id, maxFt }, selected: id }, false);
  },
  cancelTeleport(): void {
    if (ui.tp) set({ tp: null }, false);
  },
  /** 真的传过去（服务器校验距离 / 归属，回来失败会 toast） */
  teleport(id: string, x: number, y: number, maxFt: number | null): Promise<boolean> {
    const r = ui.remote;
    if (!r) return Promise.resolve(false);
    return this.map({ action: 'teleport', id, x, y, ...(maxFt != null ? { maxFt } : {}) });
  },

  dispatch(cmd: Command): DispatchResult {
    if (ui.replay !== null) ui = { ...ui, replay: null };
    return host().dispatch(cmd);
  },
  decide(value: unknown): DispatchResult {
    return host().decide(value);
  },
  cancelPending(): void {
    host().cancelPending();
  },
  undo(n = 1): void {
    if (ui.replay !== null) ui = { ...ui, replay: null };
    const s = ui.session;
    if (s && s.transactions.length - n < s.locked) { toast(`前 ${s.locked} 笔记录已归档并锁定，无法撤销至此节点。`); return; }
    host().undo(n);
  },
  /** 回滚到第 txCount 笔日志之后的状态（0 = 回到第 1 笔前） */
  rollbackTo(txCount: number): void {
    const s = ui.session;
    if (!s) return;
    const target = Math.floor(txCount);
    if (target < 0 || target >= s.transactions.length) return;
    if (target < s.locked) { toast(`前 ${s.locked} 笔记录已归档并锁定，无法回滚至此节点。`); return; }
    if (ui.replay !== null) ui = { ...ui, replay: null };
    host().rollbackTo(target);
  },
  /** 重放最后一步（日志里的「重放」）：骰子照旧，连「不问我」关掉的可选能力也重新问 */
  redo(): DispatchResult {
    if (ui.replay !== null) ui = { ...ui, replay: null };
    return host().redo();
  },
  override(txIndex: number, patch: OverridePatch): DispatchResult {
    if (ui.replay !== null) ui = { ...ui, replay: null };
    return host().override(txIndex, patch);
  },
  /** 日志里点一颗骰子重骰（英雄激励 / DM 强制） */
  rerollDie(txIndex: number, at: { tape: number; term: number; face: number }, o: { by: 'heroic' | 'dm'; who?: string; value?: number }): DispatchResult {
    if (ui.replay !== null) ui = { ...ui, replay: null };
    return host().rerollDie(txIndex, at, o);
  },
  /** 日志回放：跳到第 n 笔事务之后的状态（0 = 起点，null = 退出回放） */
  setReplay(n: number | null): void {
    const s = ui.session;
    const next = n === null || !s ? null : Math.max(0, Math.min(s.transactions.length, Math.floor(n)));
    set({ replay: next, aim: null }, false);
  },
  /** 战役资料改了：这场遭遇换成现在的本团房规，整场重算（DM） */
  refreshRules(): void {
    if (ui.remote) act({ op: 'refreshRules' });
  },
  reset(engine: Engine): void {
    host().reset(engine);
  },
  select(id: string | null, add = false): void {
    if (!add) { set({ selected: id, manySel: [] }, false); return; }
    // Shift 点：在多选里加 / 去掉（选中的那个算主选，不重复进 manySel）
    if (!id) return;
    const has = ui.manySel.includes(id) || ui.selected === id;
    if (has) {
      const rest = ui.manySel.filter((x) => x !== id);
      set({ manySel: rest, ...(ui.selected === id ? { selected: rest[0] ?? null } : {}) }, false);
      return;
    }
    set({ manySel: [...ui.manySel, id], ...(ui.selected ? {} : { selected: id }) }, false);
  },
  /** 当前要批量处理的那些（主选 + 多选，去重） */
  picked(): string[] {
    const s = ui.session;
    const all = [ui.selected, ...ui.manySel].filter((x): x is string => !!x && !!s?.state.combatants[x]);
    return [...new Set(all)];
  },
  clearMany(): void { set({ manySel: [] }, false); },
  /** 批量：heal / damage / tempHp / cond（每个目标各发一条命令） */
  /** kind = 'cond' 时 amount 是加几次（力竭这种分等级的：/cond 力竭 2 = 加两级）；'uncond' = 去掉这个状态 */
  batch(kind: 'heal' | 'damage' | 'tempHp' | 'cond' | 'uncond', amount: number | string, extra?: string, quiet = false): string | null {
    const ids = combat.picked();
    if (!ids.length) return '请先选择目标单位（按住 Shift 点击可多选）。';
    // 数值也可以写成骰子（2d6+3 / 8d6）：先掷一次，所有人吃这一次的结果，掷骰进日志
    let value = typeof amount === 'number' ? amount : NaN;
    if (typeof amount === 'string') {
      const expr = amount.trim();
      const who = { id: Math.random().toString(36).slice(2, 10), by: 0, byName: '我', at: Date.now(), afterTx: ui.session?.transactions.length ?? 0 };
      let entry: ChatRoll | null = null;
      try { entry = chatEntry(`/r ${expr} 批量${{ heal: '治疗', damage: '伤害', tempHp: '临时生命值', cond: '状态', uncond: '状态' }[kind]}`, who); }
      catch (e) { return (e as Error).message; }
      if (!entry) return `无效的表达式「${expr}」，请输入数字或骰子表达式（如 8 或 2d6+3）。`;
      value = Number(entry.results?.[0]?.total ?? NaN);
      if (!Number.isFinite(value)) return `表达式「${expr}」无法计算为有效数值。`;
      // 公开掷骰（战役里也会同步给别人）
      // 暗中执行的不发掷骰（结果在这一笔里，只有 DM 看得到）
      if (!ui.remote && !quiet) set({ chat: [...ui.chat, entry].slice(-100) });
    }
    // 状态名可以写缩写：一个字（毒）、拼音首字母（zd）、英文（poisoned）
    if (kind === 'cond' || kind === 'uncond') {
      const r = condName(extra ?? '');
      if (typeof r !== 'string') return r.error;
      extra = r;
    }
    if (kind === 'uncond') {
      const tpl = keyByName(engineRef?.rules.keys() ?? [], 'condition', extra ?? '');
      const s = ui.session;
      const gone = s ? Object.values(s.state.effects).filter((e) => ids.includes(e.bearer) && (e.key === tpl || e.name === extra)) : [];
      if (!gone.length) return `选中单位身上没有「${extra}」状态。`;
      for (const e of gone) combat.dispatch({ type: 'removeEffect', id: e.id });
      return null;
    }
    if (kind === 'cond') value = Math.max(1, Math.min(10, Math.round(Number(amount)) || 1));
    if (!Number.isFinite(value) || value <= 0) return '数值必须大于 0。';
    for (const id of ids) {
      const q = quiet ? { quiet: true } : {};
      if (kind === 'heal') combat.dispatch({ type: 'heal', id, amount: value, ...q });
      else if (kind === 'tempHp') combat.dispatch({ type: 'tempHp', id, amount: value, ...q });
      else if (kind === 'damage') combat.dispatch({ type: 'damage', id, amount: value, damageType: extra || '钝击', ...q });
      else {
        // 状态：走 applyEffect 的 template（<来源>:condition:<名>，按名字在规则书里找）
        const tpl = keyByName(engineRef?.rules.keys() ?? [], 'condition', extra ?? '');
        for (let i = 0; i < value; i++) combat.dispatch({ type: 'applyEffect', to: id, template: tpl });
      }
    }
    return null;
  },
  toggleTarget(id: string): void {
    set({ targets: ui.targets.includes(id) ? ui.targets.filter((t) => t !== id) : [...ui.targets, id] }, false);
  },
  /* ───── 荒野形态 / 魔宠 / 召唤物 ───── */
  startFormPick(formPick: FormPick): void {
    set({ formPick }, false);
  },
  cancelFormPick(): void {
    if (ui.formPick) set({ formPick: null }, false);
  },
  confirmFormPick(form: ViewInit): void {
    const p = ui.formPick;
    if (!p) return;
    set({ formPick: null }, false);
    const formView = makeView(form);
    combat.dispatch({ ...p.cmd, options: { ...(p.cmd.options ?? {}), form: formView } });
  },
  openSummon(summonerId: string | null): void {
    set({ summonFor: summonerId }, false);
  },
  addSummon(summonerId: string, view: ViewInit, count = 1): void {
    const summoner = ui.session!.state.combatants[summonerId];
    if (!summoner) return;
    const cmds: Command[] = [];
    for (let i = 1; i <= count; i++) {
      const name = count > 1 ? `${view.name} ${i}` : view.name;
      cmds.push({
        type: 'addCombatant',
        combatant: makeCombatant({
          id: uniqueId('s'),
          kind: 'monster',
          side: summoner.side,
          controller: summoner.controller,
          summoner: summonerId,
          initiative: summoner.initiative,
          view: makeView({ ...view, name }),
        }),
      });
    }
    host().add(cmds);
  },
  /* ───── 选目标模式 ───── */
  startAim(aim: Omit<Aim, 'picks'>): void {
    // 之前已经标了目标的，直接带进来（不超过上限）
    const pre = ui.targets.filter((t) => ui.session?.state.combatants[t]);
    set({ aim: { ...aim, picks: aim.max != null ? pre.slice(0, aim.max) : pre } }, false);
  },
  /** 点了一个人：加进去（能重复的再点一次就再加一份；不能重复的再点一次就去掉） */
  aimPick(id: string): void {
    const a = ui.aim;
    if (!a) return;
    if (!a.repeat && a.picks.includes(id)) { set({ aim: { ...a, picks: a.picks.filter((x) => x !== id) } }, false); return; }
    if (a.max != null && a.picks.length >= a.max) { toast(`「${a.name}」最多可选择 ${a.max} 个目标。`); return; }
    const d = a.range != null && id !== a.actor ? combat.distance(a.actor, id) : null;
    if (d != null && d > a.range!) { toast(`「${ui.session?.state.combatants[id]?.name ?? id}」距离 ${d} 尺，超出「${a.name}」的射程（${a.range} 尺）。`); return; }
    set({ aim: { ...a, picks: [...a.picks, id] } }, false);
  },
  /** 范围模板圈到的人：整个换掉 */
  aimSet(ids: string[], placed?: Aim['placed']): void {
    const a = ui.aim;
    if (a) set({ aim: { ...a, picks: ids, ...(placed ? { placed } : {}) } }, false);
  },
  /** 去掉一份 */
  aimUnpick(id: string): void {
    const a = ui.aim;
    if (!a) return;
    const i = a.picks.lastIndexOf(id);
    if (i >= 0) set({ aim: { ...a, picks: a.picks.filter((_, k) => k !== i) } }, false);
  },
  aimCancel(): void { if (ui.aim) set({ aim: null }, false); },
  aimConfirm(): void {
    const a = ui.aim;
    // 范围里一个人都没有也能放（只留下区域的火墙）
    if (!a || (!a.picks.length && !a.placed)) return;
    set({ aim: null, targets: [] });
    combat.dispatch({ ...a.cmd, targets: a.picks, ...(a.placed && a.cmd.type === 'useAction' ? { area: a.placed } : {}) } as Command);
  },
  /** 点了参与者（地图棋子、先攻条、列表）：选目标模式里是加目标，平时是选中 */
  clickCombatant(id: string, add = false): void {
    if (ui.aim) combat.aimPick(id);
    else combat.select(id, add);
  },

  /** 指令框：/r 公开掷骰、/pr 私密掷骰，别的就是一句话。写错了返回错误信息 */
  say(text: string): string | null {
    let entry: ChatRoll | null;
    try {
      entry = chatEntry(text, { id: Math.random().toString(36).slice(2, 10), by: 0, byName: '我', at: Date.now(), afterTx: ui.session?.transactions.length ?? 0 });
    } catch (e) { return (e as Error).message; }
    if (!entry) return null;
    host().chat(entry, { text });
    return null;
  },

  /** /match：把一个条目发进日志（所有人看得到原文） */
  shareTerm(term: { kind: string; name: string; source?: string }): void {
    const entry: ChatRoll = {
      id: Math.random().toString(36).slice(2, 10), by: 0, byName: '我', at: Date.now(), afterTx: ui.session?.transactions.length ?? 0,
      private: false, note: '', results: [], term,
    };
    host().chat(entry, { term });
  },
  clearTargets(): void {
    set({ targets: [] }, false);
  },
  /** mode 为空 = 跟随默认 */
  setDice(user: string, mode: DiceMode | ''): void {
    host().setDice(user, mode);
  },
  toast,

  /** 从卡片库加一个角色：现算一遍人物卡，转成参与者 */
  async addPc(engine: Engine, cardId: string): Promise<void> {
    // 存一下卡：装备条目没有 id 的补上（归档写回物品按 id 找那一件），要在算参与者之前
    cardActions.update(cardId, () => {});
    const card = getApp().cards[cardId];
    if (!card) return;
    const work = structuredClone(stripDerived(card.char));
    await tagCampaign(work, card.campaignId);
    const sheet = await engine.env.compute(work);
    const id = uniqueId('pc');
    const c = combatantFromSheet(engine.env, work, sheet, { id, controller: id, side: 'party' });
    if (!c.name) c.name = card.char.name || '未命名';
    // 一张卡同时只挂一场没归档的遭遇，同一场里也只能有一份
    const enc = encounterRef();
    if (card.pending && card.pending.encounter.id !== enc?.id && heldOpen(card.pending)) {
      toast(`「${c.name}」仍在未归档的遭遇「${card.pending.encounter.name}」中，请先将该遭遇归档或移出该角色。`);
      return;
    }
    if (Object.entries(ui.links).some(([cid, k]) => k === cardId && ui.session?.state.combatants[cid])) { toast(`「${c.name}」已在本场遭遇中。`); return; }
    // 归谁（只有战役遭遇用得上）：卡上标记了 dmControlled 或卡主就是当前 DM，直接归 DM 控制（owner: null）
    const r = ui.remote;
    const dmBound = !!card.char.dmControlled || (r?.role === 'dm' && (!card.owner || card.owner.id === r.me));
    // 卡上身上的效应（法师护甲、力竭…）一起带进来
    host().add([{ type: 'addCombatant', combatant: c, joinInitiative: true, effects: carriedEffectsOf(work, id) }], { cardId, owner: dmBound ? null : card.owner?.id });
    // 刚加进来就挂账（卡从这一刻起被这场占着），不等第一次变化
    if (enc) { lastLive.set(`${enc.id}:${id}`, 'new'); scheduleAutoWrite(); }
  },

  /** 人物卡 → 战斗：按卡上现在的样子重算数值（升级、换装备之后），作为一笔操作记进日志 */
  async refreshFromCard(engine: Engine, id: string): Promise<void> {
    const card = getApp().cards[ui.links[id]];
    if (!card) { toast('该参与者未关联人物卡，或人物卡不在本地。'); return; }
    const work = structuredClone(stripDerived(card.char));
    await tagCampaign(work, card.campaignId);
    const sheet = await engine.env.compute(work);
    const view = viewFromSheet(engine.env, work, sheet);
    if (!view.name) view.name = card.char.name || '未命名';
    const r = combat.dispatch({ type: 'refreshCombatant', id, view });
    if (r.status === 'done' && !ui.remote) toast('已按人物卡同步更新。', 'ok');
  },

  addMonster(view: ViewInit, count: number, side = 'enemy', hidden = false): void {
    const cmds: Command[] = [];
    for (let i = 1; i <= count; i++) {
      const name = count > 1 ? `${view.name} ${i}` : view.name;
      cmds.push({ type: 'addCombatant', combatant: makeCombatant({ id: uniqueId('m'), kind: 'monster', side, view: makeView({ ...view, name }) }), joinInitiative: true });
    }
    host().add(cmds, { hidden });
  },

  /** 加物件（门、箱子）：中立、不进先攻（引擎按类型「物件」跳过） */
  addObject(view: ViewInit, count: number, hidden = false): void {
    const cmds: Command[] = [];
    for (let i = 1; i <= count; i++) {
      const name = count > 1 ? `${view.name} ${i}` : view.name;
      cmds.push({ type: 'addCombatant', combatant: makeCombatant({ id: uniqueId('o'), kind: 'npc', side: 'neutral', view: makeView({ ...view, name }) }) });
    }
    host().add(cmds, { hidden });
  },

  /** 这场遭遇里有几个人带着卡（归档会写进卡的） */
  linkedCount(): number {
    const st = ui.session?.state;
    return st ? Object.keys(ui.links).filter((id) => st.combatants[id]).length : 0;
  },
  isArchived,

  /**
   * 归档：每个带卡的人把遭遇里的样子（生命值、资源、法术位、身上的效应…）写进人物卡，遭遇只剩回放。
   * 战役遭遇由服务器做（卡在服务器上改，之后同步下来）。
   */
  async archive(upTo?: number): Promise<boolean> {
    const s = ui.session;
    if (!s || isArchived()) return false;
    if (s.pending) { toast('当前有待处理的决策，请先完成或取消后再归档。'); return false; }
    const partial = upTo !== undefined && upTo < s.transactions.length;
    if (partial && upTo <= s.locked) { toast(`前 ${s.locked} 笔记录已归档。`); return false; }
    if (ui.remote) {
      try {
        const r = await api<{ cards: number }>('POST', `encounters/${ui.remote.id}/archive`, partial ? { upTo } : {});
        await pullCards();
        const what = partial ? `已归档到第 ${upTo} 笔` : '已归档';
        toast(r.cards ? `${what}，${r.cards} 张人物卡已更新` : what, 'ok');
        if (partial) set({ replay: null });
        return true;
      } catch (e) { toast((e as Error).message); return false; }
    }
    if (partial) {
      // 只归档到第 upTo 笔：卡写成那一刻的样子，挂账（最新的）留着；前面锁住，遭遇接着打
      const then = s.replayTo(upTo);
      let n = 0;
      for (const [id, cardId] of Object.entries(ui.links)) {
        const p = pendingOf(then.state, id, encounterRef()!, upTo);
        if (!p || !getApp().cards[cardId]) continue;
        cardActions.commitLive(cardId, (c) => applyPending(c, p), true);
        n++;
      }
      s.lock(upTo);
      set({ replay: null });
      toast(n ? `已归档到第 ${upTo} 笔，${n} 张人物卡已更新` : `已归档到第 ${upTo} 笔`, 'ok');
      return true;
    }
    let n = 0;
    for (const id of Object.keys(ui.links)) {
      const p = s.state.combatants[id] ? pendingFor(id) : null;
      if (p) n++;
      archiveOne(id, p);
    }
    set({ archived: true, replay: null });
    toast(n ? `已归档，${n} 张人物卡已更新` : '已归档', 'ok');
    return true;
  },
};

function uniqueId(prefix: string): string {
  const taken = ui.session?.state.combatants ?? {};
  for (;;) {
    const id = `${prefix}-${Math.random().toString(36).slice(2, 7)}`;
    if (!taken[id]) return id;
  }
}

/** 以前默认存的是 { '*': 'engine' }（那时只有两种）：当没设置，用新的默认（玩家确认、DM 全自动） */
function legacyDice(d: Record<string, DiceMode> | undefined): Record<string, DiceMode> {
  const out = { ...(d ?? {}) };
  if (out['*'] === 'engine' && Object.keys(out).length === 1) delete out['*'];
  return out;
}

/** 回放第 n 笔事务后的地图棋子位置（按事务记录里的 positions 快照与 moved 事件还原） */
export function replayedTokens(fullSession: Session, replayedSession: Session, n: number, liveTokens: Record<string, { x: number; y: number; z?: number }>): Record<string, { x: number; y: number; z?: number }> {
  const txs = fullSession.transactions;
  const k = Math.max(0, Math.min(txs.length, Math.floor(n)));
  if (k >= txs.length) return liveTokens;
  const tokens: Record<string, { x: number; y: number; z?: number }> = {};
  // 每个棋子已知的最早位置（兜底：防止第 1 笔事务前就已经摆在地图上的棋子在回放到开头时丢失位置）
  for (const [id, p] of Object.entries(liveTokens)) tokens[id] = { x: p.x, y: p.y, ...(p.z ? { z: p.z } : {}) };
  for (let i = txs.length - 1; i >= 0; i--) {
    const pos = txs[i].input.positions;
    if (pos) for (const [id, p] of Object.entries(pos)) tokens[id] = { x: p.x, y: p.y, ...(p.z ? { z: p.z } : {}) };
    for (const ev of [...txs[i].events].reverse()) {
      if (ev.type === 'moved') {
        const p = ev.payload as { id: string; from?: { x: number; y: number } };
        if (p.from) tokens[p.id] = { x: p.from.x, y: p.from.y };
      }
    }
  }
  // 从起点正向推进到第 k 笔事务结束
  for (let i = 0; i < k; i++) {
    const t = txs[i];
    if (t.input.positions) {
      for (const [id, p] of Object.entries(t.input.positions)) tokens[id] = { x: p.x, y: p.y, ...(p.z ? { z: p.z } : {}) };
    }
    if (t.input.cmd.type === 'move' && t.input.cmd.path?.length) {
      const last = t.input.cmd.path[t.input.cmd.path.length - 1];
      tokens[t.input.cmd.id] = { x: last.x, y: last.y };
    }
    for (const ev of t.events) {
      if (ev.type === 'moved') {
        const p = ev.payload as { id: string; to: { x: number; y: number } };
        tokens[p.id] = { x: p.to.x, y: p.to.y };
      }
    }
  }
  // 如果第 k 笔事务本身记了开始前的 positions（且没有在事务前被自由拖动覆盖），用它校准还没在场的人
  const out: Record<string, { x: number; y: number }> = {};
  for (const [id, p] of Object.entries(tokens)) {
    if (replayedSession.state.combatants[id]) out[id] = p;
  }
  return out;
}

/** 当前界面要展示的会话与地图（回放模式下返回第 replay 笔事务之后的快照） */
export function replayedView(u: CombatUi): { s: Session | null; remote: Remote | null } {
  if (!u.session || u.replay === null) return { s: u.session, remote: u.remote };
  const s = u.session.replayTo(u.replay);
  const remote = u.remote
    ? {
        ...u.remote,
        map: {
          ...u.remote.map,
          tokens: replayedTokens(u.session, s, u.replay, u.remote.map.tokens),
          trail: null,
        },
      }
    : null;
  return { s, remote };
}



/* ───── 人物卡 → 遭遇（CARD-LIVE.md §2.4）─────
 * 卡挂在一场没归档的遭遇里时：卡上改记账半边（扣血、用资源、休息…）翻成命令发给那场遭遇；改建卡半边（升级、换装备）让遭遇按新卡刷新。
 * 那场遭遇在哪就发到哪：本地遭遇进本地的 Session；战役遭遇正开着就走 act，没开就直接发给服务器，再把卡同步回来。 */

/** 这张卡挂在哪场遭遇里（没有 = null） */
export function encounterOfCard(cardId: string): CardPending | null {
  return getApp().cards[cardId]?.pending ?? null;
}

/** 把命令发给卡所在的那场遭遇；出错的话在卡页面的横幅上说 */
export async function sendForCard(cardId: string, cmds: Command[]): Promise<boolean> {
  const card = getApp().cards[cardId];
  const p = card?.pending;
  if (!p || !cmds.length) return false;
  const who = card.char.name || '这个角色';
  try {
    if (p.encounter.local) {
      if (ui.remote) throw new Error(`「${who}」当前位于本地遭遇中，请先在战斗页点击「离开遭遇」返回本地遭遇后再修改。`);
      if (!ui.session) initCombat(engineRef ?? await loadEngine());
      if (ui.session!.state.id !== p.encounter.id) throw new Error('关联的本地遭遇已不存在，可在人物卡上放弃这些未同步的变更。');
      for (const cmd of cmds) {
        const r = host().dispatch(cmd);
        if (r.status === 'rejected') throw new Error(r.reason);
        if (r.status === 'pending') { cardNotice('遭遇中有待处理的决策，请前往战斗页处理。'); break; }
      }
      clearTimeout(autoTimer);
      autoWrite();
      return true;
    }
    if (ui.remote?.id === p.encounter.id) {
      for (const cmd of cmds) act({ op: 'dispatch', cmd });
      return true;
    }
    for (const cmd of cmds) {
      const r = await api<{ status: string; reason?: string }>('POST', `encounters/${p.encounter.id}/act`, { op: 'dispatch', cmd });
      if (r.status === 'rejected') throw new Error(r.reason || '操作被遭遇拒绝');
    }
    await pullCards();
    return true;
  } catch (e) {
    cardNotice(`未能同步至遭遇「${p.encounter.name}」：${(e as Error).message}`);
    return false;
  }
}

/** 按卡现在的样子重算参与者，刷新遭遇里的这个人（生命值、已用次数不变） */
async function refreshCard(cardId: string): Promise<void> {
  const card = getApp().cards[cardId];
  const p = card?.pending;
  if (!p) return;
  const engine = engineRef ?? await loadEngine();
  const work = structuredClone(stripDerived(card.char));
  await tagCampaign(work, card.campaignId);
  const sheet = await engine.env.compute(work);
  const view = viewFromSheet(engine.env, work, sheet);
  if (!view.name) view.name = card.char.name || '未命名';
  await sendForCard(cardId, [{ type: 'refreshCombatant', id: p.combatantId, view }]);
}

const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
setEncounterHooks({
  live: (card, before, after) => {
    const p = card.pending!;
    const { cmds, unsupported } = liveEditCommands(p, before, after);
    void sendForCard(card.id, cmds);
    return unsupported;
  },
  // 建卡改动常常连着好几下（点选择、改数值）：停一会儿再刷新
  build: (cardId) => {
    clearTimeout(refreshTimers.get(cardId));
    refreshTimers.set(cardId, setTimeout(() => { refreshTimers.delete(cardId); void refreshCard(cardId); }, 800));
  },
});
