/**
 * 光照（地图开了「按视线遮挡」才生效）：环境光（明亮 / 微光 / 黑暗）+ 光源（摆在地图上的、带在棋子身上的）
 * + 区域自带的光照（魔法黑暗、昼明术这类）。
 *
 * 2024 规则：黑暗 = 重度遮蔽（看里面的东西等于目盲）；微光 = 轻度遮蔽（察觉劣势，引擎不算）。
 * 黑暗视觉在范围内把黑暗当微光；魔法黑暗黑暗视觉看不穿，只有魔鬼视界、盲视、真实视觉（范围内）行；
 * 隔着魔法黑暗、站在魔法黑暗里往外看也看不见。墙挡光（光照不到墙后面）。
 * 坐标都是格子单位（棋子左上角那一格 x / y，占 s 格；光源中心可以不在格点上）。
 */
import type { CombatantView, EncounterState, Id, Zone } from './types';
import type { Positions } from './tx';
import { lineBlocked, lineOfSight, sightWalls, type Wall } from './walls';

type Pt = { x: number; y: number };
type Box = { x: number; y: number; s: number };

export type Ambient = 'bright' | 'dim' | 'dark';
/** 一处有多亮；magicDark = 魔法黑暗（光照不亮、黑暗视觉看不穿） */
export type LightLevel = 'bright' | 'dim' | 'dark' | 'magicDark';
/** 区域自带的光照 */
export type ZoneLight = LightLevel;
export const ZONE_LIGHTS: ZoneLight[] = ['bright', 'dim', 'dark', 'magicDark'];
/** 光源：摆在地图上的（x / y = 中心，格子单位）或带在参与者身上的（on，跟着棋子走）。bright / dim 是尺：dim 是明亮之外再多亮多远 */
export interface LightSrc { x?: number; y?: number; on?: Id; bright: number; dim: number }
/** 发起操作时地图的光照（记在 TxInput 上，重放不变）；环境明亮、又没有光源时不记 */
export interface LightInput { ambient: Ambient; lights: LightSrc[] }
/** 和视觉有关的感官（尺）。devilsight = 魔法黑暗也看得穿的那段距离（魔鬼视界、某些魔鬼） */
export type SenseKind = 'darkvision' | 'blindsight' | 'tremorsense' | 'truesight' | 'devilsight';
export type Senses = Partial<Record<SenseKind, number>>;
export const SENSE_CN: Record<SenseKind, string> = { darkvision: '黑暗视觉', blindsight: '盲视', tremorsense: '震颤感知', truesight: '真实视觉', devilsight: '魔鬼视界' };
export const LIGHT_CN: Record<LightLevel, string> = { bright: '明亮', dim: '微光', dark: '黑暗', magicDark: '魔法黑暗' };

/** 算光照要的东西（一次操作里不变的那部分） */
export interface LightEnv {
  walls: Wall[];
  ambient: Ambient;
  lights: Array<{ c: Pt; bright: number; dim: number }>;
  /** 带光照的区域：格子 → 这格的光照 */
  zoneCells: Map<string, LightLevel[]>;
  /** 预计算标记：是否存在魔法黑暗区域格子 */
  hasMagicDark: boolean;
  /** 预计算标记：是否存在普通黑暗区域格子 */
  hasDark: boolean;
}

const RANK: Record<LightLevel, number> = { magicDark: 0, dark: 1, dim: 2, bright: 3 };
const cellKey = (p: Pt) => `${Math.floor(p.x)},${Math.floor(p.y)}`;

/** 光源中心：带在棋子身上的在棋子中间，棋子不在地图上 = 不亮 */
export function lightCenter(l: LightSrc, pos: Positions | null | undefined): Pt | null {
  if (l.on) {
    const t = pos?.[l.on];
    return t ? { x: t.x + t.s / 2, y: t.y + t.s / 2 } : null;
  }
  return l.x != null && l.y != null ? { x: l.x, y: l.y } : null;
}

export function lightEnv(state: Pick<EncounterState, 'walls' | 'zones'>, pos: Positions | null | undefined, input?: LightInput | null): LightEnv {
  const zoneCells = new Map<string, LightLevel[]>();
  let hasMagicDark = false;
  let hasDark = false;
  for (const z of Object.values(state.zones ?? {}) as Zone[]) {
    if (!z.light || !z.cells.length) continue;
    if (z.light === 'magicDark') hasMagicDark = true;
    else if (z.light === 'dark') hasDark = true;
    for (const k of z.cells) {
      const arr = zoneCells.get(k);
      if (arr) arr.push(z.light); else zoneCells.set(k, [z.light]);
    }
  }
  const lights: LightEnv['lights'] = [];
  for (const l of input?.lights ?? []) {
    const c = lightCenter(l, pos);
    if (c && l.bright + l.dim > 0) lights.push({ c, bright: Math.max(0, l.bright), dim: Math.max(0, l.dim) });
  }
  return { walls: sightWalls(state.walls), ambient: input?.ambient ?? 'bright', lights, zoneCells, hasMagicDark, hasDark };
}

/** 有没有什么会让人看不见（环境不亮，或者有魔法黑暗 / 黑暗区域）：没有就不用一格格算 */
export const lightMatters = (env: LightEnv): boolean => env.ambient !== 'bright' || env.hasMagicDark || env.hasDark;

/** 一点（格子单位）有多亮 */
export function lightAt(p: Pt, env: LightEnv): LightLevel {
  const zs = env.zoneCells.size ? env.zoneCells.get(cellKey(p)) : undefined;
  // 魔法黑暗盖过一切（非魔法的光照不亮它；昼明术驱散黑暗术要人来处理：删掉区域）
  if (zs?.includes('magicDark')) return 'magicDark';
  // 区域的光照：黑暗区域把这格压暗（光源还照得亮它），明亮 / 微光区域（昼明术）把它照亮
  let lv: LightLevel = zs?.includes('dark') ? 'dark' : env.ambient;
  for (const z of zs ?? []) if (RANK[z] > RANK[lv]) lv = z;
  if (lv === 'bright') return lv;
  for (const l of env.lights) {
    const ft = Math.hypot(p.x - l.c.x, p.y - l.c.y) * 5;
    if (ft > l.bright + l.dim + 1e-6) continue;
    const got: LightLevel = ft <= l.bright + 1e-6 ? 'bright' : 'dim';
    if (RANK[got] <= RANK[lv]) continue;
    if (env.walls.length && lineBlocked(env.walls, l.c, p)) continue;
    lv = got;
    if (lv === 'bright') break;
  }
  return lv;
}

const cellsOf = (b: Box): Pt[] => {
  const n = Math.max(1, Math.round(b.s));
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) out.push({ x: Math.floor(b.x) + i + 0.5, y: Math.floor(b.y) + j + 0.5 });
  return out;
};

/** 一个生物身上最亮的那一格（大型生物有一部分在光里就看得见那部分） */
export function lightOn(b: Box, env: LightEnv): LightLevel {
  let best: LightLevel = 'magicDark';
  for (const p of cellsOf(b)) {
    const l = lightAt(p, env);
    if (RANK[l] > RANK[best]) best = l;
    if (best === 'bright') break;
  }
  return best;
}

const isMagicDark = (p: Pt, env: LightEnv) => !!env.zoneCells.get(cellKey(p))?.includes('magicDark');

/** 两人中间隔着魔法黑暗（自己站在里面、对方整个在里面、或者视线穿过去） */
export function magicDarkBetween(a: Box, b: Box, env: LightEnv): boolean {
  if (!env.hasMagicDark) return false;
  const ca = cellsOf(a), cb = cellsOf(b);
  if (ca.every((p) => isMagicDark(p, env)) || cb.every((p) => isMagicDark(p, env))) return true;
  const own = new Set([...ca, ...cb].map(cellKey));
  const p = { x: a.x + a.s / 2, y: a.y + a.s / 2 }, q = { x: b.x + b.s / 2, y: b.y + b.s / 2 };
  const n = Math.max(2, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) * 4));
  for (let i = 1; i < n; i++) {
    const t = { x: p.x + ((q.x - p.x) * i) / n, y: p.y + ((q.y - p.y) * i) / n };
    if (!own.has(cellKey(t)) && isMagicDark(t, env)) return true;
  }
  return false;
}

/**
 * a 看不看得见 b：墙挡（lineOfSight）→ 盲视 / 真实视觉范围内看得见 → 隔着魔法黑暗只有魔鬼视界（范围内）看得穿
 * → 对方在黑暗里要黑暗视觉够得着。ft = 两人之间的距离（尺）。目盲、隐形不在这里管（scope 里再看）
 */
export function seesWith(env: LightEnv, a: Box, b: Box, senses: Senses | undefined, ft: number): boolean {
  if (env.walls.length && !lineOfSight(env.walls, a, b)) return false;
  const within = (n?: number) => !!n && ft <= n;
  if (within(senses?.blindsight) || within(senses?.truesight)) return true;
  if (magicDarkBetween(a, b, env)) return within(senses?.devilsight);
  const lv = lightOn(b, env);
  if (lv === 'bright' || lv === 'dim') return true;
  return within(senses?.darkvision) || within(senses?.devilsight);
}

/** 参与者现在的感官：本体的，加上变形（荒野形态）那张数据卡的，各取远的 */
export function sensesOf(state: Pick<EncounterState, 'combatants' | 'effects'>, id: Id): Senses | undefined {
  const base: CombatantView | undefined = state.combatants[id]?.base;
  let out: Senses | undefined = base?.senses;
  for (const e of Object.values(state.effects)) {
    if (e.bearer !== id || !e.form?.senses) continue;
    out = { ...out };
    for (const [k, v] of Object.entries(e.form.senses) as Array<[SenseKind, number]>) out[k] = Math.max(out[k] ?? 0, v);
  }
  return out;
}

/** 数据卡上的感官文字（「黑暗视觉 60 尺」「黑暗视觉120尺（不受魔法黑暗阻碍）」）→ Senses */
export function parseSenses(list: unknown): Senses | undefined {
  const out: Senses = {};
  const words: Array<[RegExp, SenseKind]> = [[/黑暗视觉|darkvision/i, 'darkvision'], [/盲视|blindsight/i, 'blindsight'], [/震颤感知|tremorsense/i, 'tremorsense'], [/真实视觉|truesight/i, 'truesight']];
  const items = Array.isArray(list) ? list.map(String) : typeof list === 'string' ? list.split(/[，,、；;]/) : [];
  for (const s of items) {
    for (const [re, k] of words) {
      const m = new RegExp(`(?:${re.source})\\s*(\\d+)`, 'i').exec(s);
      if (!m) continue;
      const n = Number(m[1]);
      out[k] = Math.max(out[k] ?? 0, n);
      // 「不受魔法黑暗阻碍」「无视魔法黑暗」：魔鬼那种看得穿魔法黑暗的黑暗视觉
      if (k === 'darkvision' && /魔法.{0,20}黑暗|magical darkness/i.test(s)) out.devilsight = Math.max(out.devilsight ?? 0, n);
    }
  }
  return Object.keys(out).length ? out : undefined;
}
