/**
 * 墙、门、窗：DM 沿格线画的线段（坐标是格子单位，格子的角是整数），存在遭遇状态里（`state.walls`）。
 *
 * - 墙：挡移动、挡视线（视线下一步做）；门：关着 = 墙，开着什么都不挡；窗：挡移动、不挡视线。
 * - 走一步算不算穿墙：棋子占的每一格各自从格子中心连到下一步的格子中心，这条线碰到墙就算穿。
 *   斜着走一步正好擦过墙角：只有两条「先横后竖 / 先竖后横」的绕法都被挡住才算穿（墙的尽头可以斜着绕过去）。
 * - 直线被挡住时，`routeAround` 按格子找一条绕过去的最短路（拖棋子绕过墙角、穿过开着的门）。
 *
 * 纯函数：引擎扣移动、服务器挪棋子、地图上拖动时的预览都用它。
 */
import type { Diagonal } from './tx';

export type WallKind = 'wall' | 'door' | 'window';
export interface Wall {
  id: string;
  a: [number, number];
  b: [number, number];
  kind: WallKind;
  /** 门：开着 */
  open?: boolean;
  /** 门：锁着（玩家打不开，DM 才能开锁） */
  locked?: boolean;
}

type Pt = { x: number; y: number };
const EPS = 1e-9;

export const WALL_CN: Record<WallKind, string> = { wall: '墙', door: '门', window: '窗' };

/** 挡不挡移动：开着的门不挡，其余都挡 */
export const blocksMove = (w: Wall): boolean => !(w.kind === 'door' && w.open);
/** 挡不挡视线：墙、关着的门挡，窗不挡 */
export const blocksSight = (w: Wall): boolean => w.kind === 'wall' || (w.kind === 'door' && !w.open);

/** 状态里挡移动的那些 */
export const moveWalls = (walls: Record<string, Wall> | undefined): Wall[] => Object.values(walls ?? {}).filter(blocksMove);

const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
const onSeg = (p: Pt, a: Pt, b: Pt) =>
  Math.min(a.x, b.x) - EPS <= p.x && p.x <= Math.max(a.x, b.x) + EPS && Math.min(a.y, b.y) - EPS <= p.y && p.y <= Math.max(a.y, b.y) + EPS;

/** 两条线段相交；proper = 只算真的穿过去（碰到端点、擦边不算） */
export function segHit(p1: Pt, p2: Pt, q1: Pt, q2: Pt, proper = false): boolean {
  const d1 = cross(q1, q2, p1), d2 = cross(q1, q2, p2), d3 = cross(p1, p2, q1), d4 = cross(p1, p2, q2);
  const s = (v: number) => (Math.abs(v) < EPS ? 0 : Math.sign(v));
  const [s1, s2, s3, s4] = [s(d1), s(d2), s(d3), s(d4)];
  if (s1 * s2 < 0 && s3 * s4 < 0) return true;
  if (proper) return false;
  return (s1 === 0 && onSeg(p1, q1, q2)) || (s2 === 0 && onSeg(p2, q1, q2)) || (s3 === 0 && onSeg(q1, p1, p2)) || (s4 === 0 && onSeg(q2, p1, p2));
}

const wallPts = (w: Wall): [Pt, Pt] => [{ x: w.a[0], y: w.a[1] }, { x: w.b[0], y: w.b[1] }];
const lineBlocked = (walls: Wall[], p: Pt, q: Pt, proper = false) => walls.some((w) => {
  const [a, b] = wallPts(w);
  return segHit(p, q, a, b, proper);
});

/**
 * 体型 s 的棋子从 a 走到 b（左上角坐标）会不会穿墙。walls 只传挡移动的。
 * 按格子走的一步（横竖斜一格）按上面说的斜角规则；别的（自由移动、跨好几格）按直线。
 */
export function stepBlocked(walls: Wall[], a: Pt, b: Pt, s = 1): boolean {
  if (!walls.length) return false;
  const dx = b.x - a.x, dy = b.y - a.y;
  if (!dx && !dy) return false;
  const unit = [a.x, a.y, b.x, b.y].every(Number.isInteger) && Math.abs(dx) <= 1 && Math.abs(dy) <= 1;
  const n = Math.max(1, Math.round(s));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const p = { x: a.x + i + 0.5, y: a.y + j + 0.5 };
      const q = { x: p.x + dx, y: p.y + dy };
      if (!unit || !dx || !dy) {
        if (lineBlocked(walls, p, q)) return true;
        continue;
      }
      // 斜一格：真的穿过一道墙 → 挡；否则两种绕法都被挡才算挡（夹在两道墙的拐角里）
      if (lineBlocked(walls, p, q, true)) return true;
      const viaX = { x: p.x + dx, y: p.y }, viaY = { x: p.x, y: p.y + dy };
      const r1 = lineBlocked(walls, p, viaX) || lineBlocked(walls, viaX, q);
      const r2 = lineBlocked(walls, p, viaY) || lineBlocked(walls, viaY, q);
      if (r1 && r2) return true;
    }
  }
  return false;
}

/** 一条路径（一串位置）第一步穿墙的下标（path[i-1] → path[i]），没穿返回 -1 */
export function pathBlockedAt(walls: Wall[], path: Pt[], s = 1): number {
  if (!walls.length) return -1;
  for (let i = 1; i < path.length; i++) if (stepBlocked(walls, path[i - 1], path[i], s)) return i;
  return -1;
}

/**
 * 直线被墙挡住时绕过去：按格子（横竖斜一格一步）找花移动力最少的路，返回含两端的一串格子；走不到 → null。
 * 只在起点终点外扩 margin 格的方框里找（墙围起来的房间外面绕很远的路不找）。
 * 5-10-5 规则下斜走的单双数也算进去（同一格「已经斜走过单数次」和「双数次」当两个状态）。
 */
export function routeAround(walls: Wall[], from: Pt, to: Pt, s = 1, diagonal: Diagonal = '5', margin = 20): Pt[] | null {
  if (![from.x, from.y, to.x, to.y].every(Number.isInteger)) return null;
  const x0 = Math.min(from.x, to.x) - margin, x1 = Math.max(from.x, to.x) + margin;
  const y0 = Math.min(from.y, to.y) - margin, y1 = Math.max(from.y, to.y) + margin;
  const W = x1 - x0 + 1, H = y1 - y0 + 1;
  const alt = diagonal === '5-10-5';
  const states = W * H * (alt ? 2 : 1);
  if (states > 400_000) return null;
  const idx = (x: number, y: number, par: number) => ((y - y0) * W + (x - x0)) * (alt ? 2 : 1) + par;
  const dist = new Float64Array(states).fill(Infinity);
  const prev = new Int32Array(states).fill(-1);
  // 小顶堆：[距离, 状态]
  const heap: Array<[number, number]> = [];
  const push = (d: number, v: number) => {
    heap.push([d, v]);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = (): [number, number] => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  const start = idx(from.x, from.y, 0);
  dist[start] = 0;
  push(0, start);
  const decode = (v: number) => {
    const par = alt ? v % 2 : 0;
    const c = alt ? (v - par) / 2 : v;
    return { x: (c % W) + x0, y: Math.floor(c / W) + y0, par };
  };
  let goal = -1;
  while (heap.length) {
    const [d, v] = pop();
    if (d > dist[v]) continue;
    const cur = decode(v);
    if (cur.x === to.x && cur.y === to.y) { goal = v; break; }
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (!dx && !dy) continue;
        const nx = cur.x + dx, ny = cur.y + dy;
        if (nx < x0 || nx > x1 || ny < y0 || ny > y1) continue;
        if (stepBlocked(walls, cur, { x: nx, y: ny }, s)) continue;
        const diag = dx && dy;
        // 一样远的几条路里挑斜走少的（斜着多加一点点），免得最后几步无故拐来拐去；真正的尺数由调用方按 pathFeet 算
        const cost = (!diag ? 5 : diagonal === 'free' ? 5 * Math.SQRT2 : alt ? (cur.par ? 10 : 5) : 5) + (diag ? 0.001 : 0);
        const par = alt && diag ? 1 - cur.par : cur.par;
        const nv = idx(nx, ny, par);
        if (d + cost < dist[nv] - EPS) {
          dist[nv] = d + cost;
          prev[nv] = v;
          push(dist[nv], nv);
        }
      }
    }
  }
  if (goal < 0) return null;
  const out: Pt[] = [];
  for (let v = goal; v >= 0; v = prev[v]) {
    const c = decode(v);
    out.push({ x: c.x, y: c.y });
    if (v === start) break;
  }
  return out.reverse();
}

/** 点到线段的距离 */
function ptSeg(p: Pt, a: Pt, b: Pt): number {
  const vx = b.x - a.x, vy = b.y - a.y;
  const len = vx * vx + vy * vy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / len)) : 0;
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

/** 站在门边（5 尺内）：门这条线段离棋子占的方块不超过一格 */
export function nearWall(w: Wall, p: { x: number; y: number; s: number }): boolean {
  const [a, b] = wallPts(w);
  const box = { x0: p.x, y0: p.y, x1: p.x + p.s, y1: p.y + p.s };
  const inside = (q: Pt) => q.x >= box.x0 && q.x <= box.x1 && q.y >= box.y0 && q.y <= box.y1;
  if (inside(a) || inside(b)) return true;
  const corners: Pt[] = [{ x: box.x0, y: box.y0 }, { x: box.x1, y: box.y0 }, { x: box.x1, y: box.y1 }, { x: box.x0, y: box.y1 }];
  // 线段穿过方块
  for (let i = 0; i < 4; i++) if (segHit(a, b, corners[i], corners[(i + 1) % 4])) return true;
  // 最近距离：线段端点到方块、方块的角到线段
  const dBox = (q: Pt) => Math.hypot(Math.max(box.x0 - q.x, 0, q.x - box.x1), Math.max(box.y0 - q.y, 0, q.y - box.y1));
  const d = Math.min(dBox(a), dBox(b), ...corners.map((c) => ptSeg(c, a, b)));
  return d <= 1 + EPS;
}

/** 点（格子单位）到墙的距离：地图上点选墙用 */
export const distToWall = (w: Wall, p: Pt): number => {
  const [a, b] = wallPts(w);
  return ptSeg(p, a, b);
};
