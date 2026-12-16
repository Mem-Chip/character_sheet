/**
 * 地图上的事：一格一格走（借机攻击、进出区域）、推离 / 拉近、区域的生效、放下 / 挪动 / 移除区域。
 *
 * 棋子位置不在遭遇状态里（地图是服务器的），引擎每笔操作拿一份快照（tx.pos）。
 * 引擎移动了棋子就发 `moved` 事件（最后停在哪），服务器照着改地图。
 */
import { activeTemplates, effectiveView, effectsOf, endEffect, entryOf } from './effects';
import { currentAction, spellMetaOf, type ActionInstance } from './instance';
import { runNodes, collectDamageDefs, unarmedRef } from './exec';
import { nameOf } from './scope';
import { fireWindow } from './triggers';
import type { Positions, Tx } from './tx';
import type { Id, Zone, ZoneWhen } from './types';
import { moveWalls, stepBlocked } from './walls';

type Cell = { x: number; y: number };
type Pos = Positions[string];

const key = (x: number, y: number) => `${x},${y}`;

export const sizeToGrid = (sz?: string): number =>
  sz === 'L' || sz === '大型' ? 2 : sz === 'H' || sz === '巨型' ? 3 : sz === 'G' || sz === '超巨型' ? 4 : 1;

/**
 * 棋子占的格子。自由移动时棋子可以不在格点上：压住某格超过四分之一格宽（两个方向都是）才算占了那格
 * （在格点上的就是正好 s × s 格）
 */
export function cellsOf(p: Pos): string[] {
  const out: string[] = [];
  const x0 = Math.floor(p.x + 0.25), x1 = Math.ceil(p.x + p.s - 0.25) - 1;
  const y0 = Math.floor(p.y + 0.25), y1 = Math.ceil(p.y + p.s - 0.25) - 1;
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push(key(x, y));
  return out;
}

/** 召唤物入场：若召唤者在地图上有位置，在召唤者身旁找最近空位放上棋子并发 moved 事件 */
export function placeSummon(tx: Tx, summoner: Id, summonId: Id, size: string | undefined, cause: number | null): void {
  const pos = tx.pos;
  const sp = pos?.[summoner];
  if (!pos || !sp) return;
  const s = sizeToGrid(size);
  const taken = new Set<string>();
  for (const [k, p] of Object.entries(pos)) {
    const c = tx.state.combatants[k];
    if (c && !c.live.dead) for (const cell of cellsOf(p)) taken.add(cell);
  }
  const free = (x: number, y: number) => {
    if (x < 0 || y < 0) return false;
    return cellsOf({ x, y, s }).every((c) => !taken.has(c));
  };
  let picked: Cell = { x: sp.x + sp.s, y: sp.y };
  outer: for (let r = 1; r <= 6; r++) {
    for (let dy = -r; dy <= sp.s - 1 + r; dy++) {
      for (let dx = -r; dx <= sp.s - 1 + r; dx++) {
        const x = sp.x + dx;
        const y = sp.y + dy;
        if (free(x, y)) {
          picked = { x, y };
          break outer;
        }
      }
    }
  }
  pos[summonId] = { x: picked.x, y: picked.y, s };
  tx.emit('moved', { id: summonId, from: picked, to: picked, forced: true }, cause);
}

/** 大区域格子数组 → Set 缓存（WeakMap 自动随旧数组回收；顺带校验 length 防止原地改动） */
const zoneCellSetCache = new WeakMap<string[], { len: number; set: Set<string> }>();
function zoneCellSet(cells: string[]): Set<string> {
  const cached = zoneCellSetCache.get(cells);
  if (cached && cached.len === cells.length) return cached.set;
  const set = new Set(cells);
  zoneCellSetCache.set(cells, { len: cells.length, set });
  return set;
}

/** 判定一组格子是否在区域内：小区域直接线性扫描，大区域走缓存 Set O(1) 查找 */
function cellsInZone(z: Zone, cs: string[]): boolean {
  if (!z.cells.length) return false;
  if (z.cells.length > 8) {
    const set = zoneCellSet(z.cells);
    return z.fully ? cs.every((c) => set.has(c)) : cs.some((c) => set.has(c));
  }
  return z.fully ? cs.every((c) => z.cells.includes(c)) : cs.some((c) => z.cells.includes(c));
}

/** 在不在区域里：占到一格就算；标了 fully 的要每一格都在里面（「完全位于」） */
const inZone = (z: Zone, p: Pos) => cellsInZone(z, cellsOf(p));

/**
 * 沿路径走要多花的移动力（困难地形）：每一步的落脚处（棋子占的任何一格）在困难地形里，这一步的距离就再花一遍
 * （按格子走一步 = 5 尺；自由移动时一步不到一格，按直线长度算，最后取整到尺）。
 * 纯函数：引擎扣移动力、地图上拖棋子时的预览都用它。
 */
export function difficultExtra(zones: Record<string, Zone> | undefined, path: Cell[], s: number, terrain?: { difficult: string[] }): number {
  // 底图刷的困难地形 + 标了 difficult 的区域
  const rough = new Set<string>(terrain?.difficult ?? []);
  for (const z of Object.values(zones ?? {})) if (z.difficult) for (const c of z.cells) rough.add(c);
  if (!rough.size) return 0;
  let extra = 0;
  for (let i = 1; i < path.length; i++) {
    if (!cellsOf({ ...path[i], s }).some((c) => rough.has(c))) continue;
    const a = path[i - 1], b = path[i];
    const grid = [a.x, a.y, b.x, b.y].every(Number.isInteger);
    extra += grid ? 5 : Math.hypot(b.x - a.x, b.y - a.y) * 5;
  }
  return Math.round(extra);
}

/** 困难地形不多花移动力的（效应 flags.ignores 里有 difficultTerrain） */
export function ignoresDifficult(tx: Tx, id: Id): boolean {
  return activeTemplates(tx, id).some((a) => a.tpl.flags?.ignores?.includes('difficultTerrain'));
}

/** 一个参与者现在在哪些区域里 */
export function zonesAt(tx: Tx, id: Id): Zone[] {
  const p = tx.pos?.[id];
  if (!p) return [];
  return Object.values(tx.state.zones ?? {}).filter((z) => inZone(z, p));
}

/** 从 a 走到 b 的格子（先斜着走，再直走），含两端 */
export function lineCells(a: Cell, b: Cell): Cell[] {
  // 自由移动（不在格点上）：沿直线每隔不到一格取一个点
  if (![a.x, a.y, b.x, b.y].every(Number.isInteger)) {
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y))));
    const r = (v: number) => Math.round(v * 100) / 100;
    return Array.from({ length: n + 1 }, (_, i) => ({ x: r(a.x + ((b.x - a.x) * i) / n), y: r(a.y + ((b.y - a.y) * i) / n) }));
  }
  const out = [{ ...a }];
  let { x, y } = a;
  while (x !== b.x || y !== b.y) {
    x += Math.sign(b.x - x);
    y += Math.sign(b.y - y);
    out.push({ x, y });
  }
  return out;
}

/* ------------------------------ 借机攻击 ------------------------------ */

/**
 * 近战触及（尺）：手上拿着有触及词条的武器 10 尺，否则 5 尺。
 * 没有近战武器的也能徒手打击（规则书登记了 core.unarmedStrike 时）= 5 尺；都没有 = null
 */
export function reachOf(tx: Tx, id: Id): number | null {
  // 背包里的武器来不及拔：只看拿在手上的
  const melee = effectiveView(tx, id).attacks.filter((a) => a.melee && a.held !== false);
  if (!melee.length) return unarmedRef(tx, id) ? 5 : null;
  return melee.some((a) => a.reach) ? 10 : 5;
}

/** mover 从 from 走到 to 时触及关系的变化：离开了谁的触及范围、进了谁的（只看敌人；没有近战攻击的没有触及） */
export function reachChanges(tx: Tx, mover: Id, from: Cell, to: Cell): { left: Id[]; entered: Id[] } {
  const pos = tx.pos, me = pos?.[mover], sp = tx.spatial;
  const out = { left: [] as Id[], entered: [] as Id[] };
  if (!pos || !me || !sp) return out;
  const side = tx.state.combatants[mover]?.side;
  const at = (c: Cell) => { me.x = c.x; me.y = c.y; };
  const back = { x: me.x, y: me.y };
  for (const e of Object.values(tx.state.combatants)) {
    if (e.id === mover || e.side === side || e.live.dead || !pos[e.id]) continue;
    const reach = reachOf(tx, e.id);
    if (reach === null) continue;
    at(from);
    const d0 = sp.distance(e.id, mover);
    at(to);
    const d1 = sp.distance(e.id, mover);
    if (d0 === null || d1 === null) continue;
    if (d0 <= reach && d1 > reach) out.left.push(e.id);
    if (d0 > reach && d1 <= reach) out.entered.push(e.id);
  }
  at(back);
  return out;
}

/** 谁会因为 mover 从 from 走到 to 而能借机攻击（离开了他的触及范围） */
export const provokers = (tx: Tx, mover: Id, from: Cell, to: Cell): Id[] => reachChanges(tx, mover, from, to).left;

/** 移动不引发借机攻击（撤离、各种「不会引发借机攻击」的能力）：效应上的 `flags.cannot: ['provoke']` */
function disengaged(tx: Tx, id: Id): boolean {
  return activeTemplates(tx, id).some((a) => a.tpl.flags?.cannot?.includes('provoke'));
}

/**
 * 走一步离开了谁的触及：发 leftReach、开窗口。借机攻击本身是规则数据（rules-2024 的「借机攻击」：
 * 挂在这个窗口上的反应），哨兵、战地施法者这些和它在同一个窗口里一起问。
 * event.provokes = 这次移动会不会引发借机攻击（撤离了就不会；哨兵这类「撤离了也能打」的看它）。
 * 返回值表示窗口内是否实际触发了额外事件（供调用方决定能否复用同一步算好的 entered 列表）。
 */
function opportunity(tx: Tx, mover: Id, from: Cell, to: Cell, cause: number | null, with_: Id[] = [], left?: Id[]): boolean {
  let reacted = false;
  for (const e of left ?? provokers(tx, mover, from, to)) {
    if (with_.includes(e)) continue;   // 被拖着一起走的人：一直贴着，不算离开触及
    if (!tx.state.combatants[mover] || tx.state.combatants[mover].live.dead) return reacted;
    const provokes = !disengaged(tx, mover);
    const seq = tx.emit('leftReach', { id: mover, from: e, provokes }, cause);
    fireWindow(tx, { event: 'leftReach', window: 'after', actor: mover, target: e, scope: { event: { provokes, forced: false } }, cause: seq });
    if (tx.state.seq !== seq) reacted = true;
  }
  return reacted;
}

/* ------------------------------ 走 ------------------------------ */

/**
 * 一格一格走过 path（含起点）。
 *
 * 移动和施法一样有前后两个窗口（event = { id, by, forced, ft }）：
 *   - moved before：还没走，cancel = 拦下这次移动（新锻臂铠「阻止盟友被推离 / 拉近」）；
 *   - moved after：走完了，ft = 实际走了几尺（轰雷剑「目标自愿移动 5 尺以上就受伤」）。
 * 每一步：先看离开了谁的触及范围（还在原来那格时，借机攻击挂在 leftReach 上），走过去，再看进了谁的触及范围（enteredReach：
 * 长柄武器大师）、进出了哪些区域。forced = 被推、被拉（不引发借机攻击；进触及、进区域照算）。走的人倒下 / 速度变成 0 就停下。
 */
export function travel(tx: Tx, id: Id, path: Cell[], o: { forced: boolean; by?: Id; cause: number | null; with?: Id[]; noProvoke?: boolean }): void {
  const me = tx.pos?.[id];
  if (!me || path.length < 2) return;
  const by = o.by ?? id;
  const plan = { cancelled: false };
  fireWindow(tx, {
    event: 'moved', window: 'before', actor: by, target: id,
    scope: { event: { id, by, forced: o.forced, ft: (path.length - 1) * 5 } },
    modify: (m) => { if (m.op === 'cancel') plan.cancelled = true; },
    cause: o.cause,
  });
  if (plan.cancelled) {
    tx.emit('note', { text: `${nameOf(tx, id)} 的这次移动被拦下了`, owner: id }, o.cause);
    return;
  }
  const from = { x: me.x, y: me.y };
  let steps = 0;
  /** 一路上到过谁 5 尺以内（moved after 的 event.near：四象神通这类「移动经过的生物」） */
  const near = new Set<Id>();
  for (let i = 1; i < path.length; i++) {
    const c = tx.state.combatants[id];
    if (!c || c.live.dead || c.live.hp <= 0) break;
    const prev = { x: me.x, y: me.y };
    let entered: Id[] | null = null;
    if (!o.forced) {
      if (!o.noProvoke) {
        // 同一步只算一次 reachChanges：同时得到 left 和 entered，若借机窗口未改变状态且位置未变则直接复用 entered
        const rc = reachChanges(tx, id, prev, path[i]);
        const reacted = opportunity(tx, id, prev, path[i], o.cause, o.with, rc.left);
        if (!reacted && me.x === prev.x && me.y === prev.y) entered = rc.entered;
      }
      const after = tx.state.combatants[id];
      if (!after || after.live.dead || after.live.hp <= 0) break;
      if (effectiveView(tx, id).speed === 0) break;
    }
    if (entered === null) entered = reachChanges(tx, id, prev, path[i]).entered;
    me.x = path[i].x;
    me.y = path[i].y;
    steps++;
    for (const other of Object.keys(tx.state.combatants)) {
      if (other === id || !tx.pos?.[other]) continue;
      const d = tx.spatial?.distance(id, other);
      if (typeof d === 'number' && d <= 5) near.add(other);
    }
    for (const e of entered) {
      if (!tx.state.combatants[id] || tx.state.combatants[id].live.dead) break;
      const seq = tx.emit('enteredReach', { id, of: e, forced: o.forced }, o.cause);
      fireWindow(tx, { event: 'enteredReach', window: 'after', actor: id, target: e, scope: { event: { id, of: e, forced: o.forced } }, cause: seq });
    }
    const zones = Object.values(tx.state.zones ?? {});
    if (zones.length) {
      const prevCells = cellsOf({ x: prev.x, y: prev.y, s: me.s });
      let nowX = me.x, nowY = me.y, nowS = me.s;
      let nowCells = cellsOf(me);
      for (const z of zones) {
        if (me.x !== nowX || me.y !== nowY || me.s !== nowS) {
          nowX = me.x; nowY = me.y; nowS = me.s;
          nowCells = cellsOf(me);
        }
        const was = cellsInZone(z, prevCells), now = cellsInZone(z, nowCells);
        if (!was && now) enterZone(tx, z, id, o.cause);
        else if (was && !now) leaveZone(tx, z, id, o.cause);
        // 「在里面每移动 5 尺」：这一步落在里面就算（走进来那一步也算）
        if (now && tx.state.zones?.[z.id]) runZone(tx, z, id, 'move', o.cause);
      }
    }
  }
  if (me.x !== from.x || me.y !== from.y) {
    const seq = tx.emit('moved', { id, from, to: { x: me.x, y: me.y }, forced: o.forced }, o.cause);
    fireWindow(tx, {
      event: 'moved', window: 'after', actor: by, target: id,
      scope: { event: { id, by, forced: o.forced, ft: steps * 5, from, to: { x: me.x, y: me.y }, near: [...near] } }, cause: seq,
    });
  }
}

/* ------------------------------ 状态对移动的限制 ------------------------------ */

/** 某格到某人的距离（临时把 id 挪到那一格量，量完放回） */
function distFrom(tx: Tx, id: Id, at: Cell, other: Id): number | null {
  const me = tx.pos?.[id];
  if (!me || !tx.spatial) return null;
  const save = { x: me.x, y: me.y };
  me.x = at.x; me.y = at.y;
  const d = tx.spatial.distance(id, other);
  me.x = save.x; me.y = save.y;
  return d;
}

/**
 * 恐慌：不能自愿往恐惧源靠近（效应 flags.cannot 里的 `moveCloser:source`）。
 * 路上任何一步比上一步离恐惧源近就不行；返回拦下的原因，没问题返回 null。
 */
export function fearBlocks(tx: Tx, id: Id, path: Cell[]): string | null {
  for (const at of activeTemplates(tx, id)) {
    const src = at.effect.source;
    if (!src || src === id || !at.tpl.flags?.cannot?.includes('moveCloser:source') || !tx.pos?.[src]) continue;
    for (let i = 1; i < path.length; i++) {
      const a = distFrom(tx, id, path[i - 1], src), b = distFrom(tx, id, path[i], src);
      if (a !== null && b !== null && b < a) return `${nameOf(tx, id)} ${at.effect.name}：不能往 ${nameOf(tx, src)} 靠近`;
    }
  }
  return null;
}

const SIZE_RANK = ['微型', '小型', '中型', '大型', '巨型', '超巨型'];
const rankOf = (sz?: string) => { const i = SIZE_RANK.indexOf(sz ?? ''); return i < 0 ? 2 : i; };

/** 被这个人擒抱着的（受擒效应的来源是他，且在地图上） */
export function grappledBy(tx: Tx, id: Id): Id[] {
  return Object.values(tx.state.effects)
    .filter((e) => e.source === id && e.bearer !== id && /:condition:受擒(#|$)/.test(e.key) && !e.suppressed && tx.pos?.[e.bearer])
    .map((e) => e.bearer)
    .filter((b, i, xs) => xs.indexOf(b) === i && !tx.state.combatants[b]?.live.dead);
}

/** 拖着被擒的人走，每尺多花 1 尺（被擒的比你小两级以上不算） */
export function dragCostMult(tx: Tx, id: Id, dragged: Id[]): number {
  const me = rankOf(effectiveView(tx, id).size);
  return dragged.some((g) => me - rankOf(effectiveView(tx, g).size) < 2) ? 2 : 1;
}

/** 擒抱者走完之后，被擒的人跟着平移同样的路线（保持相对位置；强迫移动，不引借机攻击） */
export function dragAlong(tx: Tx, id: Id, path: Cell[], dragged: Id[], cause: number | null): void {
  const start = path[0];
  for (const g of dragged) {
    const gp = tx.pos?.[g];
    if (!gp) continue;
    const ox = gp.x - start.x, oy = gp.y - start.y;
    travel(tx, g, path.map((c) => ({ x: c.x + ox, y: c.y + oy })), { forced: true, by: id, cause });
  }
}

/** 推离 / 拉近：沿着两者连线的方向走直线，碰到别的棋子、墙就停；拉近到贴身为止 */
export function shove(tx: Tx, by: Id, target: Id, ft: number, mode: 'push' | 'pull', cause: number | null): boolean {
  const pos = tx.pos, a = pos?.[by], b = pos?.[target], sp = tx.spatial;
  if (!pos || !a || !b || !sp || by === target) return false;
  const ca = { x: a.x + (a.s - 1) / 2, y: a.y + (a.s - 1) / 2 }, cb = { x: b.x + (b.s - 1) / 2, y: b.y + (b.s - 1) / 2 };
  let dx = cb.x - ca.x, dy = cb.y - ca.y;
  if (mode === 'pull') { dx = -dx; dy = -dy; }
  // 方向取最接近的八个方向之一
  const sx = Math.abs(dx) >= Math.abs(dy) / 2 ? Math.sign(dx) : 0;
  const sy = Math.abs(dy) >= Math.abs(dx) / 2 ? Math.sign(dy) : 0;
  if (!sx && !sy) return false;
  const others = Object.entries(pos).filter(([k]) => k !== target && tx.state.combatants[k] && !tx.state.combatants[k].live.dead);
  const blocked = (c: Cell) => {
    const mine = cellsOf({ ...c, s: b.s });
    return others.some(([, p]) => cellsOf(p).some((x) => mine.includes(x)));
  };
  const walls = moveWalls(tx.state.walls);
  const path: Cell[] = [{ x: b.x, y: b.y }];
  let cur = { x: b.x, y: b.y };
  for (let i = 0; i < Math.floor(ft / 5); i++) {
    const next = { x: cur.x + sx, y: cur.y + sy };
    if (blocked(next) || stepBlocked(walls, cur, next, b.s)) break;
    if (mode === 'pull') {
      const save = { x: b.x, y: b.y };
      b.x = cur.x; b.y = cur.y;
      const d = sp.distance(by, target);
      b.x = save.x; b.y = save.y;
      if (d !== null && d <= 5) break;
    }
    path.push(next);
    cur = next;
  }
  if (path.length < 2) return true;
  travel(tx, target, path, { forced: true, by, cause });
  return true;
}

/* ------------------------------ 区域 ------------------------------ */

const WHY_CN: Record<ZoneWhen, string> = {
  enter: '进入', turnStart: '在里面开始回合', turnEnd: '在里面结束回合', create: '在区域出现的地方', leave: '离开', move: '在里面移动',
};

/** 这个区域对这个人起不起作用（只对敌人 / 盟友的） */
function affects(tx: Tx, z: Zone, victim: Id): boolean {
  if (z.affects === 'all' || !z.source || !tx.state.combatants[z.source]) return true;
  const same = tx.state.combatants[z.source].side === tx.state.combatants[victim]?.side;
  return z.affects === 'enemies' ? !same : same;
}

function zoneCtx(tx: Tx, z: Zone, victim: Id, nodes: Zone['do'], cause: number | null) {
  const self = z.source && tx.state.combatants[z.source] ? z.source : victim;
  return {
    self, source: z.source, targets: [victim], target: victim, attacker: self,
    entryKey: z.entryKey, actionName: z.name, cause, locals: {}, slot: z.slot, zone: z.id,
    damageDefs: collectDamageDefs(nodes), originKind: (z.source ? 'spell' : 'feature') as 'spell' | 'feature', vars: { ...(z.vars ?? {}) },
  };
}

/** 「待在里面就有」的效果：还没挂上就挂（同一个区域挂的效应只留一份） */
function applyWhile(tx: Tx, z: Zone, victim: Id, cause: number | null): void {
  const live = tx.state.zones?.[z.id];
  const c = tx.state.combatants[victim];
  if (!live?.while?.length || !c || c.live.dead || !affects(tx, live, victim)) return;
  if (effectsOf(tx, victim).some((e) => e.zone === live.id)) return;
  runNodes(tx, live.while, { ...zoneCtx(tx, live, victim, live.while, cause), zoneWhile: true });
}

/** 摘掉这个人（null = 所有人）身上随这个区域的效应 */
function dropWhile(tx: Tx, zoneId: string, victim: Id | null, reason: string, cause: number | null): void {
  for (const e of Object.values(tx.state.effects)) {
    if (e.zone === zoneId && (victim === null || e.bearer === victim)) endEffect(tx, e.id, reason, cause);
  }
}

/** 进入区域：先挂「待在里面」的效果，再按 enter 结算 */
export function enterZone(tx: Tx, z: Zone, victim: Id, cause: number | null): void {
  applyWhile(tx, z, victim, cause);
  runZone(tx, z, victim, 'enter', cause);
}

/** 离开区域：摘掉随区域的效应，再按 leave 结算 */
export function leaveZone(tx: Tx, z: Zone, victim: Id, cause: number | null): void {
  dropWhile(tx, z.id, victim, `离开「${z.name}」`, cause);
  runZone(tx, z, victim, 'leave', cause);
}

/** 区域对一个生物生效一次 */
export function runZone(tx: Tx, z: Zone, victim: Id, why: ZoneWhen, cause: number | null): void {
  const c = tx.state.combatants[victim];
  if (!c || c.live.dead || !z.on.includes(why)) return;
  const live = tx.state.zones?.[z.id];
  if (!live || !affects(tx, live, victim)) return;
  if (live.oncePerTurn && live.hits[victim] === tx.turnKey()) return;
  if (live.confirm) {
    const ans = tx.decide({
      kind: 'ask', to: 'dm', prompt: `区域「${live.name}」`, options: [],
      questions: [{ id: 'zone', text: `${nameOf(tx, victim)} ${WHY_CN[why]}「${live.name}」：生效吗？`, guess: true, scope: 'once' }],
      default: { zone: true },
    }) as Record<string, boolean>;
    if (!ans?.zone) return;
  }
  const seq = tx.emit('zoneHit', { zone: live.id, name: live.name, id: victim, at: tx.turnKey(), why }, cause);
  withZoneInstance(tx, live, victim, seq, () => runNodes(tx, live.do, zoneCtx(tx, live, victim, live.do, seq)));
}

/**
 * 区域每次生效都算「放出它的那道法术」的一次结算：压一个动作实例（instance.ts），
 * 这样区域造成的伤害也是法术伤害（强效塑能这类修正认得出来），区域的 do 里也能读 action.spell.*。
 * 实例从区域记着的条目键、施法者、环阶现搭 —— 不用另存，已经放在地图上的区域也认得。DM 画的区域没有施法者，不压。
 */
function withZoneInstance(tx: Tx, z: Zone, victim: Id, seq: number, fn: () => void): void {
  if (!z.source || !tx.state.combatants[z.source]) { fn(); return; }
  const entry = entryOf(tx, z.source, z.entryKey);
  const action = entry?.actions?.[0];
  const isSpell = /:spell:/.test(z.entryKey) || !!action?.tags?.includes('spell');
  const meta = isSpell ? spellMetaOf(z.entryKey, entry, action ?? { id: '', name: z.name, activation: 'none', root: [] }) : null;
  const inst: ActionInstance = {
    seq, by: z.source, name: entry?.name ?? z.name, key: z.entryKey, kind: isSpell ? 'spell' : 'feature',
    economy: 'none', onMyTurn: tx.state.round === null || tx.state.order[tx.state.turnIndex] === z.source || !tx.state.order.includes(z.source),
    spell: meta ? { ...meta, slot: z.slot ?? meta.level } : null,
    attack: null, targets: [victim], marks: { ...((z.marks ?? {}) as ActionInstance['marks']) }, markRoll: {}, paid: { resources: [] },
    parent: currentAction(tx), pending: null, zone: z.id, results: {}, last: victim, damage: null,
  };
  const before = JSON.stringify(inst.marks);
  tx.actions.push(inst);
  try { fn(); } finally { tx.actions.pop(); }
  // 这次生效做了新记号：记回区域上（走事件，撤销 / 重放才对得上）
  const after = JSON.stringify(inst.marks);
  if (after !== before && tx.state.zones?.[z.id]) tx.emit('zoneMarked', { zone: z.id, marks: JSON.parse(after) }, seq);
}

/**
 * 回合开始 / 结束：这个人所在的区域各生效一次。
 * 顺带对一遍账：DM 按住 Shift 摆位置、传送这些不经过引擎的移动 —— 已经不在里面的摘掉随区域的效应，新到里面的补挂。
 */
export function zonesOnTurn(tx: Tx, id: Id, why: 'turnStart' | 'turnEnd', cause: number | null): void {
  const here = zonesAt(tx, id);
  if (tx.pos?.[id]) {
    for (const e of effectsOf(tx, id)) {
      if (e.zone && !here.some((z) => z.id === e.zone)) endEffect(tx, e.id, '已经不在区域里', cause);
    }
  }
  for (const z of here) applyWhile(tx, z, id, cause);
  for (const z of here) runZone(tx, z, id, why, cause);
}

/** 地图上有位置、活着的参与者里，哪些在这个区域里 */
function inside(tx: Tx, z: Zone): Id[] {
  const pos = tx.pos;
  if (!pos) return [];
  return Object.keys(pos).filter((id) => tx.state.combatants[id] && !tx.state.combatants[id].live.dead && inZone(z, pos[id]));
}

/** 放下一块区域：已经在里面的挂上「待在里面」的效果、按 create 结算 */
export function placeZone(tx: Tx, zone: Zone, cause: number | null): void {
  const seq = tx.emit('zoneCreated', { zone }, cause);
  const z = tx.state.zones?.[zone.id];
  if (!z) return;
  for (const id of inside(tx, z)) {
    applyWhile(tx, z, id, seq);
    runZone(tx, z, id, 'create', seq);
  }
}

/** 把区域挪到新格子：挪走后不在里面的算离开，新压到的算进入（「区域移入生物的空间」） */
export function relocateZone(tx: Tx, z: Zone, cells: string[], tpl: Record<string, unknown> | undefined, cause: number | null): void {
  const before = new Set(inside(tx, z));
  const seq = tx.emit('zoneMoved', { id: z.id, name: z.name, cells: cells.slice(), ...(tpl ? { tpl } : {}) }, cause);
  const live = tx.state.zones?.[z.id];
  if (!live) return;
  const after = inside(tx, live);
  for (const id of before) if (!after.includes(id)) leaveZone(tx, live, id, seq);
  for (const id of after) if (!before.has(id) && tx.state.zones?.[z.id]) enterZone(tx, live, id, seq);
}

/** DM 改区域（editZone）：改完 while 的，在里面的人换成新的「待在里面」效应 */
export function editZone(tx: Tx, z: Zone, patch: Record<string, unknown>, cause: number | null): void {
  const round = tx.state.round;
  const fields: Record<string, unknown> = { ...patch };
  if ('rounds' in patch) {
    delete fields.rounds;
    const r = patch.rounds as number | null;
    fields.untilRound = r && r > 0 && round !== null ? round + r : null;
  }
  const seq = tx.emit('zoneEdited', { id: z.id, name: z.name, patch: fields }, cause);
  if (!('while' in patch)) return;
  const live = tx.state.zones?.[z.id];
  if (!live) return;
  dropWhile(tx, z.id, null, `「${z.name}」改了`, seq);
  for (const id of inside(tx, live)) applyWhile(tx, live, id, seq);
}

/** 区域消失：随它的效应一起摘掉 */
export function removeZone(tx: Tx, z: Zone, reason: string, cause: number | null): void {
  const seq = tx.emit('zoneRemoved', { id: z.id, name: z.name, reason }, cause);
  dropWhile(tx, z.id, null, `「${z.name}」消失`, seq);
}

/** 新一轮开始：到期的区域消失 */
export function expireZones(tx: Tx, round: number, cause: number | null): void {
  for (const z of Object.values(tx.state.zones ?? {})) {
    if (z.untilRound !== null && round >= z.untilRound) removeZone(tx, z, '持续时间到', cause);
  }
}

/** 效应结束（专注，或区域 withEffect 指的那个）：随它的区域消失 */
export function zonesOfConcentration(tx: Tx, concId: string, cause: number | null, reason = '专注结束'): void {
  for (const z of Object.values(tx.state.zones ?? {})) {
    if (z.link === concId) removeZone(tx, z, reason, cause);
  }
}
