/**
 * 页面状态：角色卡库、当前页、主题。存 localStorage。
 * 角色只存「玩家填的东西」（不带 `_` 开头的派生物）；派生结果每次现算。
 */
import { useSyncExternalStore } from 'react';
import { blankCharacter, ensureItemIds, LEGACY_FIELDS, type CharData } from '../../src/sheet';
import { withPending, type CardPending } from '../../src/bridge/pending';

export type Page = 'library' | 'data' | 'sheet' | 'combat' | 'campaigns' | 'notes';
export type Theme = 'light' | 'dark';

export interface Card {
  id: string;
  char: CharData;
  updatedAt: number;
  /** 服务器上的修订号（没有 = 只在本机） */
  rev?: number;
  /** 本机改过、还没传上去 */
  dirty?: boolean;
  /** 卡主（登录后从服务器来；没有 = 自己的本机卡） */
  owner?: { id: number; name: string };
  campaignId?: string | null;
  /** 登录时选了「不上传」的本机卡 */
  localOnly?: boolean;
  /**
   * 挂账（CARD-LIVE.md）：卡在一场没归档的遭遇里时，遭遇里的样子。卡面显示「卡 + 挂账」，归档时才写进 char。
   * 战役遭遇的由服务器写（同步时带下来），本地遭遇的由这台电脑写；都不算「改过」、不上传。
   */
  pending?: CardPending | null;
}

/** 卡面上看到的样子：卡 + 挂账 */
export const shownChar = (card: Card): CharData => withPending(card.char, card.pending);

/** 挂账期间不能在卡上直接改的记账字段（以遭遇为准）。装备不在里面：换装备是建卡的事 */
const LIVE_FIELDS = ['hp', 'deathSaves', 'slots', 'pactUsed', 'resources', 'hitDiceSpent', 'inspiration', 'effects'] as const;
const LIVE_CN: Record<string, string> = { hp: '生命值', deathSaves: '死亡豁免', slots: '法术位', pactUsed: '契约法术位', resources: '资源', hitDiceSpent: '生命骰', inspiration: '英雄激励', effects: '效应' };
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** 卡页面要告诉用户的话（挂账期间改记账没存、发给遭遇被拒…）：卡页面的横幅显示 */
type NoticeListener = (text: string) => void;
const noticeListeners = new Set<NoticeListener>();
export function onNotice(l: NoticeListener): () => void { noticeListeners.add(l); return () => noticeListeners.delete(l); }
export function notice(text: string): void { for (const l of noticeListeners) l(text); }

/**
 * 战斗模块挂进来的两个回调（store 不直接依赖战斗模块）：
 * - live：挂账期间在卡上改了记账半边 → 翻成命令发给那场遭遇；返回翻不了的字段名
 * - build：挂账期间改了建卡半边（升级、换装备）→ 按新卡刷新遭遇里的这个人
 */
const encounterHooks: { live: ((card: Card, before: CharData, after: CharData) => string[]) | null; build: ((cardId: string) => void) | null } = { live: null, build: null };
export function setEncounterHooks(h: Partial<typeof encounterHooks>): void { Object.assign(encounterHooks, h); }

/**
 * 改卡时要存的东西。没挂账：原样存。有挂账：next 是在「卡 + 挂账」上改出来的，
 * 记账字段一律保留卡上原来的，改动翻成命令发给遭遇（翻不了的报出来）；其余字段照存。
 * 装备没动就保留原来的（不把挂账里用掉的药水写进卡）。
 */
function mergeEdit(card: Card, next: CharData): CharData {
  if (!card.pending) return next;
  const shown = shownChar(card);
  const out = { ...next };
  const changed: string[] = [];
  for (const f of LIVE_FIELDS) {
    if (!same(next[f], shown[f])) changed.push(LIVE_CN[f]);
    if (f in card.char) out[f] = card.char[f]; else delete out[f];
  }
  if (same(next.equipment, shown.equipment)) out.equipment = card.char.equipment;
  if (changed.length) {
    const left = encounterHooks.live ? encounterHooks.live(card, shown, next) : changed;
    if (left.length) notice(`${left.join('、')}在战斗期间无法从人物卡直接修改，未保存更改；请前往「战斗」页调整。`);
  }
  return out;
}

/** 存一张卡；挂账期间建卡半边变了就让遭遇按新卡刷新。装备条目顺手补上稳定 id（归档写回物品按它找） */
function save(card: Card, merged: CharData): void {
  if (Array.isArray(merged.equipment)) {
    const eq = structuredClone(merged.equipment);
    if (ensureItemIds(eq)) merged = { ...merged, equipment: eq };
  }
  if (same(merged, stripDerived(card.char))) return;
  set({ cards: { ...state.cards, [card.id]: { ...card, char: merged, updatedAt: Date.now(), dirty: true } } });
  if (card.pending) encounterHooks.build?.(card.id);
}

/** 同步层（sync.ts）挂进来的回调：卡变了 / 删了 */
const hooks = { changed: () => {}, removed: (_card: Card) => {} };
export function setStoreHooks(h: Partial<typeof hooks>): void { Object.assign(hooks, h); }

export interface AppState {
  cards: Record<string, Card>;
  order: string[];
  currentId: string | null;
  page: Page;
  theme: Theme;
  palette: Palette;
  width: PageWidth;
  termDelay: number;
  /** 战斗行动栏的图标格下面写不写名字 */
  hotLabels: boolean;
}

/** 页面最大宽度（人物卡、卡片库这些页；地图视图总是铺满） */
export type PageWidth = 'narrow' | 'medium' | 'wide';
export const WIDTHS: Array<[PageWidth, string]> = [['narrow', '窄'], ['medium', '中'], ['wide', '宽']];

/** 配色（和浅色 / 深色独立）：灰蓝、灰绿、典籍（米纸 + 陶赭）、极简（纯黑灰阶） */
export type Palette = 'slate' | 'sage' | 'codex' | 'minimal';
export const PALETTES: Array<[Palette, string]> = [['slate', '灰蓝'], ['sage', '灰绿'], ['codex', '典籍'], ['minimal', '极简']];

/** 词条悬浮提示延迟（毫秒）：-1 为关闭悬停，0 为即时，>0 为延迟毫秒数 */
export const TERM_DELAYS: Array<[number, string]> = [
  [-1, '关闭'],
  [0, '即时 (0 ms)'],
  [200, '快速 (200 ms)'],
  [400, '中速 (400 ms)'],
  [700, '稍慢 (700 ms)'],
  [1200, '慢速 (1.2 s)'],
];

const KEY = 'dnd2024-engine:v1';
const THEME_KEY = 'dnd2024-engine:theme';
const PALETTE_KEY = 'dnd2024-engine:palette';
const WIDTH_KEY = 'dnd2024-engine:width';
const TERM_DELAY_KEY = 'dnd2024-engine:term-delay';
const HOT_LABELS_KEY = 'dnd2024-engine:hot-labels';

/** 存之前去掉：算出来的（_ 开头）、原项目带过来但没人用的老字段 */
export const stripDerived = (c: CharData): CharData =>
  Object.fromEntries(Object.entries(c).filter(([k]) => !k.startsWith('_') && !LEGACY_FIELDS.includes(k))) as CharData;

function load(): AppState {
  let theme: Theme = 'light';
  let palette: Palette = 'slate';
  let width: PageWidth = 'medium';
  let termDelay = 300;
  let hotLabels = true;
  try {
    if (localStorage.getItem(HOT_LABELS_KEY) === '0') hotLabels = false;
    const td = localStorage.getItem(TERM_DELAY_KEY);
    if (td != null && !isNaN(Number(td))) termDelay = Number(td);
    const w = localStorage.getItem(WIDTH_KEY);
    if (WIDTHS.some(([k]) => k === w)) width = w as PageWidth;
    const p = localStorage.getItem(PALETTE_KEY);
    if (PALETTES.some(([k]) => k === p)) palette = p as Palette;
    const t = localStorage.getItem(THEME_KEY);
    if (t === 'dark' || t === 'light') theme = t;
    else if (matchMedia('(prefers-color-scheme: dark)').matches) theme = 'dark';
  } catch { /* 隐私模式：用默认 */ }
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const s = JSON.parse(raw) as Partial<AppState>;
      return { cards: s.cards ?? {}, order: s.order ?? [], currentId: s.currentId ?? null, page: s.page ?? 'library', theme, palette, width, termDelay, hotLabels };
    }
  } catch { /* 坏了就从空的开始 */ }
  return { cards: {}, order: [], currentId: null, page: 'library', theme, palette, width, termDelay, hotLabels };
}

let state: AppState = load();
const listeners = new Set<() => void>();

const HEAVY_KEYS: ReadonlyArray<keyof AppState> = ['cards', 'order', 'currentId', 'page'];
let heavyTimer: ReturnType<typeof setTimeout> | undefined;
let heavyDirty = false;

/** 立即将重数据（cards / order / currentId / page）落盘到 localStorage */
export function flushStorePersist(): void {
  if (heavyTimer !== undefined) {
    clearTimeout(heavyTimer);
    heavyTimer = undefined;
  }
  if (!heavyDirty) return;
  heavyDirty = false;
  try {
    localStorage.setItem(KEY, JSON.stringify({ cards: state.cards, order: state.order, currentId: state.currentId, page: state.page }));
  } catch { /* 存不下（配额）：这次会话照常用 */ }
}

function scheduleHeavyPersist(): void {
  heavyDirty = true;
  clearTimeout(heavyTimer);
  heavyTimer = setTimeout(flushStorePersist, 150);
}

/** 轻偏好独立同步写入，切主题/配色/宽度/悬浮延迟/图标名时不序列化整份 cards */
function persistPrefs(next: Partial<AppState>): void {
  try {
    if ('theme' in next) localStorage.setItem(THEME_KEY, state.theme);
    if ('palette' in next) localStorage.setItem(PALETTE_KEY, state.palette);
    if ('width' in next) localStorage.setItem(WIDTH_KEY, state.width);
    if ('termDelay' in next) localStorage.setItem(TERM_DELAY_KEY, String(state.termDelay));
    if ('hotLabels' in next) localStorage.setItem(HOT_LABELS_KEY, state.hotLabels ? '1' : '0');
  } catch { /* 存不下（配额）：这次会话照常用 */ }
}

function set(next: Partial<AppState>): void {
  state = { ...state, ...next };
  persistPrefs(next);
  if (HEAVY_KEYS.some((k) => k in next)) scheduleHeavyPersist();
  for (const l of listeners) l();
  if (next.cards) hooks.changed();
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', flushStorePersist);
  window.addEventListener('pagehide', flushStorePersist);
}

/** 同步层用：直接换掉卡（不标「改过」） */
export function setCards(cards: Record<string, Card>, order: string[]): void {
  set({ cards, order, currentId: state.currentId && cards[state.currentId] ? state.currentId : null });
}

export function useApp(): AppState {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => state);
}
export const getApp = () => state;

export const newId = () => 'c-' + crypto.randomUUID();

export const actions = {
  go(page: Page) { set({ page }); },
  setTheme(theme: Theme) {
    document.documentElement.dataset.theme = theme;
    set({ theme });
  },
  setPalette(palette: Palette) {
    document.documentElement.dataset.palette = palette;
    set({ palette });
  },
  setWidth(width: PageWidth) {
    document.documentElement.dataset.width = width;
    set({ width });
  },
  setTermDelay(termDelay: number) {
    set({ termDelay });
  },
  setHotLabels(hotLabels: boolean) {
    set({ hotLabels });
  },
  open(id: string) { set({ currentId: id, page: 'sheet' }); },

  create(seed: Partial<CharData> = {}): string {
    const id = newId();
    const char = { ...blankCharacter(), name: '新角色', ...seed };
    set({ cards: { ...state.cards, [id]: { id, char, updatedAt: Date.now(), dirty: true } }, order: [id, ...state.order], currentId: id, page: 'sheet' });
    return id;
  },

  /** 改一张卡：在副本上改，改完整体替换（React 能看出变化） */
  update(id: string, fn: (c: CharData) => void): void {
    const card = state.cards[id];
    if (!card) return;
    const char = structuredClone(stripDerived(shownChar(card)));
    fn(char);
    save(card, mergeEdit(card, char));
  },

  /** 整张换掉（char 是在卡面上看到的样子上改出来的：有挂账时记账字段不存） */
  replace(id: string, char: CharData): void {
    const card = state.cards[id];
    if (!card) return;
    save(card, mergeEdit(card, stripDerived(char)));
  },

  /** 归档：直接改卡的记账半边（不经过挂账的拦截），同时清掉挂账（keepPending：只归档到某一笔，遭遇还在打，挂账留着） */
  commitLive(id: string, fn: (c: CharData) => void, keepPending = false): void {
    const card = state.cards[id];
    if (!card) return;
    const char = structuredClone(stripDerived(card.char));
    fn(char);
    set({ cards: { ...state.cards, [id]: { ...card, char, ...(keepPending ? {} : { pending: null }), updatedAt: Date.now(), dirty: true } } });
  },

  /** 写 / 清挂账：不算「改过」，不上传 */
  setPending(id: string, pending: CardPending | null): void {
    const card = state.cards[id];
    if (!card || same(card.pending, pending)) return;
    set({ cards: { ...state.cards, [id]: { ...card, pending } } });
  },

  remove(id: string): void {
    const cards = { ...state.cards };
    const gone = cards[id];
    delete cards[id];
    if (gone) hooks.removed(gone);
    set({ cards, order: state.order.filter((x) => x !== id), currentId: state.currentId === id ? null : state.currentId });
  },

  duplicate(id: string): void {
    const card = state.cards[id];
    if (!card) return;
    actions.create({ ...structuredClone(card.char), name: `${card.char.name || '未命名'}（副本）` });
  },

  /** 导入：本项目的导出、原项目的导出（{ char }）、或者裸角色对象都认 */
  importJson(text: string): string {
    const j = JSON.parse(text);
    const char = j?.char && typeof j.char === 'object' ? j.char : j;
    if (!char || typeof char !== 'object' || !('abilities' in char || 'classes' in char)) throw new Error('无效的人物卡数据格式');
    return actions.create(stripDerived({ ...blankCharacter(), ...char }));
  },

  exportJson(id: string): string {
    const card = state.cards[id];
    return JSON.stringify({ app: 'dnd2024-engine', exportedAt: new Date().toISOString(), char: stripDerived(card.char) }, null, 1);
  },
};

if (typeof document !== 'undefined') {
  document.documentElement.dataset.theme = state.theme;
  document.documentElement.dataset.palette = state.palette;
  document.documentElement.dataset.width = state.width;
}
