/**
 * 墙、门、窗：DM 沿格线画的线段（坐标是格子单位，格子的角是整数），存在遭遇状态里（`state.walls`）。
 *
 * - 墙：挡移动、挡视线；门：关着 = 墙，开着什么都不挡；窗：挡移动、不挡视线；
 *   矮墙（石栏、箱子、翻倒的桌子）：不挡移动、不挡视线，只给半身掩护（见 cover.ts）。
 * - 走一步算不算穿墙：棋子占的每一格各自从格子中心连到下一步的格子中心，这条线碰到墙就算穿。
 *   斜着走一步正好擦过墙角：只有两条「先横后竖 / 先竖后横」的绕法都被挡住才算穿（墙的尽头可以斜着绕过去）。
 * - 直线被挡住时，`routeAround` 按格子找一条绕过去的最短路（拖棋子绕过墙角、穿过开着的门）。
 *
 * 纯函数：引擎扣移动、服务器挪棋子、地图上拖动时的预览都用它。
 */
import type { Diagonal } from './tx';

export type WallKind = 'wall' | 'door' | 'window' | 'low';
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

export const WALL_CN: Record<WallKind, string> = { wall: '墙', door: '门', window: '窗', low: '矮墙' };

/** 挡不挡移动：开着的门、矮墙不挡，其余都挡 */
export const blocksMove = (w: Wall): boolean => w.kind !== 'low' && !(w.kind === 'door' && w.open);
/** 挡不挡视线：墙、关着的门挡，窗不挡 */
export const blocksSight = (w: Wall): boolean => w.kind === 'wall' || (w.kind === 'door' && !w.open);

/** 状态里挡移动的那些 */
export const moveWalls = (walls: Record<string, Wall> | undefined): Wall[] => Object.values(walls ?? {}).filter(blocksMove);
/** 矮墙（只管掩护） */
export const lowWalls = (walls: Record<string, Wall> | undefined): Wall[] => Object.values(walls ?? {}).filter((w) => w.kind === 'low');

/** 两条线段相交（零分配标量版本，含快速 AABB 包围盒剪枝）；proper = 只算真的穿过去（碰到端点、擦边不算） */
function segHitXY(
  p1x: number, p1y: number, p2x: number, p2y: number,
  q1x: number, q1y: number, q2x: number, q2y: number,
  proper = false,
): boolean {
  // 快速 AABB 包围盒不相交剪枝
  const pMinX = p1x < p2x ? p1x : p2x;
  const pMaxX = p1x < p2x ? p2x : p1x;
  const qMinX = q1x < q2x ? q1x : q2x;
  const qMaxX = q1x < q2x ? q2x : q1x;
  if (pMaxX + EPS < qMinX || qMaxX + EPS < pMinX) return false;
  const pMinY = p1y < p2y ? p1y : p2y;
  const pMaxY = p1y < p2y ? p2y : p1y;
  const qMinY = q1y < q2y ? q1y : q2y;
  const qMaxY = q1y < q2y ? q2y : q1y;
  if (pMaxY + EPS < qMinY || qMaxY + EPS < pMinY) return false;

  const qx = q2x - q1x, qy = q2y - q1y;
  const d1 = qx * (p1y - q1y) - qy * (p1x - q1x);
  const d2 = qx * (p2y - q1y) - qy * (p2x - q1x);
  const s1 = d1 >= EPS ? 1 : d1 <= -EPS ? -1 : 0;
  const s2 = d2 >= EPS ? 1 : d2 <= -EPS ? -1 : 0;
  if (proper && s1 * s2 >= 0) return false;

  const px = p2x - p1x, py = p2y - p1y;
  const d3 = px * (q1y - p1y) - py * (q1x - p1x);
  const d4 = px * (q2y - p1y) - py * (q2x - p1x);
  const s3 = d3 >= EPS ? 1 : d3 <= -EPS ? -1 : 0;
  const s4 = d4 >= EPS ? 1 : d4 <= -EPS ? -1 : 0;
  if (s1 * s2 < 0 && s3 * s4 < 0) return true;
  if (proper) return false;
  return (
    (s1 === 0 && qMinX - EPS <= p1x && p1x <= qMaxX + EPS && qMinY - EPS <= p1y && p1y <= qMaxY + EPS) ||
    (s2 === 0 && qMinX - EPS <= p2x && p2x <= qMaxX + EPS && qMinY - EPS <= p2y && p2y <= qMaxY + EPS) ||
    (s3 === 0 && pMinX - EPS <= q1x && q1x <= pMaxX + EPS && pMinY - EPS <= q1y && q1y <= pMaxY + EPS) ||
    (s4 === 0 && pMinX - EPS <= q2x && q2x <= pMaxX + EPS && pMinY - EPS <= q2y && q2y <= pMaxY + EPS)
  );
}

/** 两条线段相交；proper = 只算真的穿过去（碰到端点、擦边不算） */
export function segHit(p1: Pt, p2: Pt, q1: Pt, q2: Pt, proper = false): boolean {
  return segHitXY(p1.x, p1.y, p2.x, p2.y, q1.x, q1.y, q2.x, q2.y, proper);
}

const wallPts = (w: Wall): [Pt, Pt] => [{ x: w.a[0], y: w.a[1] }, { x: w.b[0], y: w.b[1] }];

/** 零分配判断线段 (p1x,p1y)→(p2x,p2y) 是否碰到任一墙体 */
function lineBlockedXY(walls: Wall[], p1x: number, p1y: number, p2x: number, p2y: number, proper = false): boolean {
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (segHitXY(p1x, p1y, p2x, p2y, w.a[0], w.a[1], w.b[0], w.b[1], proper)) return true;
  }
  return false;
}

export const lineBlocked = (walls: Wall[], p: Pt, q: Pt, proper = false) =>
  lineBlockedXY(walls, p.x, p.y, q.x, q.y, proper);

/** 棋子停在 at 时，自身占用的空间会不会骑在墙上（大型生物两格之间夹着墙，或自由移动时身体压住墙） */
function boxStraddlesWall(walls: Wall[], at: Pt, s: number): boolean {
  const n = Math.max(1, Math.round(s));
  if (n > 1) {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const cx = at.x + i + 0.5, cy = at.y + j + 0.5;
        if (i + 1 < n && lineBlockedXY(walls, cx, cy, cx + 1, cy)) return true;
        if (j + 1 < n && lineBlockedXY(walls, cx, cy, cx, cy + 1)) return true;
      }
    }
  }
  if (!Number.isInteger(at.x) || !Number.isInteger(at.y)) {
    const pad = 0.15;
    const x0 = at.x + pad, y0 = at.y + pad, x1 = at.x + s - pad, y1 = at.y + s - pad;
    if (x1 > x0 && y1 > y0) {
      if (lineBlockedXY(walls, x0, y0, x1, y1)) return true;
      if (lineBlockedXY(walls, x1, y0, x0, y1)) return true;
    }
  }
  return false;
}

/**
 * 体型 s 的棋子从 a 走到 b（左上角坐标）会不会穿墙。walls 只传挡移动的。
 * 按格子走的一步（横竖斜一格）按上面说的斜角规则；别的（自由移动、跨好几格）按直线。
 */
export function stepBlocked(walls: Wall[], a: Pt, b: Pt, s = 1): boolean {
  if (!walls.length) return false;
  const dx = b.x - a.x, dy = b.y - a.y;
  if (!dx && !dy) return false;
  if (boxStraddlesWall(walls, b, s)) return true;
  const unit = Number.isInteger(a.x) && Number.isInteger(a.y) && Number.isInteger(b.x) && Number.isInteger(b.y) && Math.abs(dx) <= 1 && Math.abs(dy) <= 1;
  const n = Math.max(1, Math.round(s));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const px = a.x + i + 0.5, py = a.y + j + 0.5;
      const qx = px + dx, qy = py + dy;
      if (!unit || !dx || !dy) {
        if (lineBlockedXY(walls, px, py, qx, qy)) return true;
        continue;
      }
      // 斜一格：真的穿过一道墙 → 挡；否则两种绕法都被挡才算挡（夹在两道墙的拐角里）
      if (lineBlockedXY(walls, px, py, qx, qy, true)) return true;
      const r1 = lineBlockedXY(walls, px, py, qx, py) || lineBlockedXY(walls, qx, py, qx, qy);
      const r2 = lineBlockedXY(walls, px, py, px, qy) || lineBlockedXY(walls, px, qy, qx, qy);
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
 * 直线被墙挡住时绕过去：按格子（横竖斜一格一步）用 A* 找花移动力最少的路，返回含两端的一串格子；走不到 → null。
 * 只在起点终点外扩 margin 格的方框里找（墙围起来的房间外面绕很远的路不找）。
 * 5-10-5 规则下斜走的单双数也算进去（同一格「已经斜走过单数次」和「双数次」当两个状态）。
 */
export function routeAround(
  walls: Wall[], from: Pt, to: Pt, s = 1, diagonal: Diagonal = '5', margin = 20,
  allowed?: (x: number, y: number) => boolean,
  bounds?: { x0: number; y0: number; x1: number; y1: number },
): Pt[] | null {
  if (!Number.isInteger(from.x) || !Number.isInteger(from.y) || !Number.isInteger(to.x) || !Number.isInteger(to.y)) return null;
  let x0 = Math.min(from.x, to.x) - margin, x1 = Math.max(from.x, to.x) + margin;
  let y0 = Math.min(from.y, to.y) - margin, y1 = Math.max(from.y, to.y) + margin;
  if (bounds) {
    // 寻路不越出地图边界，避免从地图外围（如 x=-1 / y=-1）绕过贴边房间的墙
    x0 = Math.max(x0, Math.min(bounds.x0, from.x, to.x));
    y0 = Math.max(y0, Math.min(bounds.y0, from.y, to.y));
    x1 = Math.min(x1, Math.max(bounds.x1, from.x, to.x));
    y1 = Math.min(y1, Math.max(bounds.y1, from.y, to.y));
  }
  // 寻路前按搜索区域 AABB 快筛墙体，跳过完全不在搜索盒内的墙
  const nSize = Math.max(1, Math.round(s));
  const bx0 = x0, by0 = y0, bx1 = x1 + nSize, by1 = y1 + nSize;
  const nearWalls: Wall[] = [];
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    const wx0 = w.a[0] < w.b[0] ? w.a[0] : w.b[0];
    const wx1 = w.a[0] < w.b[0] ? w.b[0] : w.a[0];
    const wy0 = w.a[1] < w.b[1] ? w.a[1] : w.b[1];
    const wy1 = w.a[1] < w.b[1] ? w.b[1] : w.a[1];
    if (wx1 + EPS >= bx0 && wx0 - EPS <= bx1 && wy1 + EPS >= by0 && wy0 - EPS <= by1) {
      nearWalls.push(w);
    }
  }
  if (boxStraddlesWall(nearWalls, to, s)) return null;
  const W = x1 - x0 + 1, H = y1 - y0 + 1;
  const alt = diagonal === '5-10-5';
  const free = diagonal === 'free';
  const states = W * H * (alt ? 2 : 1);
  if (states > 400_000) return null;
  const idx = (x: number, y: number, par: number) => ((y - y0) * W + (x - x0)) * (alt ? 2 : 1) + par;
  const dist = new Float64Array(states).fill(Infinity);
  const prev = new Int32Array(states).fill(-1);

  // 容许且一致的 A* 启发函数（保证首次弹出终点即全局最优）：
  // - '5'：Chebyshev 下界 5 * max(dx, dy)
  // - 'free'：Octile 下界 5 * max(dx, dy) + 5 * (sqrt(2) - 1) * min(dx, dy)
  // - '5-10-5'：含奇偶状态的一致下界 5 * max(dx, dy) + 5 * floor((min(dx, dy) + par) / 2)
  //   （par=0 时即 5 * max(dx, dy) + 5 * floor(min(dx, dy) / 2)，par=1 时下一斜步起记 10 尺）
  const OCTILE_DIAG = 5 * (Math.SQRT2 - 1);
  const heur = (x: number, y: number, par: number): number => {
    const adx = x > to.x ? x - to.x : to.x - x;
    const ady = y > to.y ? y - to.y : to.y - y;
    const hi = adx > ady ? adx : ady;
    const lo = adx > ady ? ady : adx;
    if (free) return 5 * hi + OCTILE_DIAG * lo;
    if (alt) return 5 * hi + 5 * ((lo + par) >> 1);
    return 5 * hi;
  };

  // 小顶堆（平行数组避免每次 push 分配元组）：按 f = g + h 排序
  const heapF: number[] = [];
  const heapG: number[] = [];
  const heapV: number[] = [];
  const push = (f: number, g: number, v: number) => {
    let i = heapF.length;
    heapF.push(f);
    heapG.push(g);
    heapV.push(v);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapF[p] <= f) break;
      heapF[i] = heapF[p];
      heapG[i] = heapG[p];
      heapV[i] = heapV[p];
      i = p;
    }
    heapF[i] = f;
    heapG[i] = g;
    heapV[i] = v;
  };
  const pop = (): number => {
    const topV = heapV[0];
    const lastF = heapF.pop()!;
    const lastG = heapG.pop()!;
    const lastV = heapV.pop()!;
    const len = heapF.length;
    if (len) {
      let i = 0;
      for (;;) {
        const l = (i << 1) + 1, r = l + 1;
        let m = i;
        let mF = lastF;
        if (l < len && heapF[l] < mF) { m = l; mF = heapF[l]; }
        if (r < len && heapF[r] < mF) { m = r; }
        if (m === i) break;
        heapF[i] = heapF[m];
        heapG[i] = heapG[m];
        heapV[i] = heapV[m];
        i = m;
      }
      heapF[i] = lastF;
      heapG[i] = lastG;
      heapV[i] = lastV;
    }
    return topV;
  };

  const start = idx(from.x, from.y, 0);
  dist[start] = 0;
  push(heur(from.x, from.y, 0), 0, start);
  const curPt: Pt = { x: 0, y: 0 };
  const nextPt: Pt = { x: 0, y: 0 };
  let goal = -1;
  while (heapF.length) {
    const gCur = heapG[0];
    const v = pop();
    if (gCur > dist[v]) continue;
    const par = alt ? (v & 1) : 0;
    const c = alt ? (v >> 1) : v;
    const cx = (c % W) + x0;
    const cy = Math.floor(c / W) + y0;
    if (cx === to.x && cy === to.y) { goal = v; break; }
    curPt.x = cx;
    curPt.y = cy;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (!dx && !dy) continue;
        const nx = cx + dx, ny = cy + dy;
        if (nx < x0 || nx > x1 || ny < y0 || ny > y1) continue;
        if (allowed && !(nx === to.x && ny === to.y) && !allowed(nx, ny)) continue;
        nextPt.x = nx;
        nextPt.y = ny;
        if (stepBlocked(nearWalls, curPt, nextPt, s)) continue;
        const diag = dx !== 0 && dy !== 0;
        // 一样远的几条路里挑斜走少的（斜着多加一点点），免得最后几步无故拐来拐去；真正的尺数由调用方按 pathFeet 算
        const cost = (!diag ? 5 : free ? 5 * Math.SQRT2 : alt ? (par ? 10 : 5) : 5) + (diag ? 0.001 : 0);
        const npar = alt && diag ? 1 - par : par;
        const nv = idx(nx, ny, npar);
        const ng = gCur + cost;
        if (ng < dist[nv] - EPS) {
          dist[nv] = ng;
          prev[nv] = v;
          push(ng + heur(nx, ny, npar), ng, nv);
        }
      }
    }
  }
  if (goal < 0) return null;
  const out: Pt[] = [];
  for (let v = goal; v >= 0; v = prev[v]) {
    const c = alt ? (v >> 1) : v;
    out.push({ x: (c % W) + x0, y: Math.floor(c / W) + y0 });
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

/**
 * 画门 / 窗时，如果它恰好叠在一段共线的墙上，把那段墙切开让出门 / 窗的位置（免得开着的门下面还压着一道隐形墙，继续挡移动、视线和掩护）。
 * 没重叠返回 null；有重叠返回切剩下的 0 / 1 / 2 段墙。
 */
export function splitWallByOpening(
  wall: Pick<Wall, 'a' | 'b'>,
  opening: Pick<Wall, 'a' | 'b'>,
): Array<{ a: [number, number]; b: [number, number] }> | null {
  const [ax, ay] = wall.a, [bx, by] = wall.b;
  const ux = bx - ax, uy = by - ay;
  const len2 = ux * ux + uy * uy;
  if (len2 < 1e-8) return null;
  const len = Math.sqrt(len2);
  const [cx, cy] = opening.a, [dx, dy] = opening.b;
  // 门 / 窗两端都要落在这道墙所在的直线上（留一点 Alt 不吸附的容差）
  const distLine = (px: number, py: number) => Math.abs((px - ax) * uy - (py - ay) * ux) / len;
  if (distLine(cx, cy) > 0.05 || distLine(dx, dy) > 0.05) return null;
  const t1 = ((cx - ax) * ux + (cy - ay) * uy) / len2;
  const t2 = ((dx - ax) * ux + (dy - ay) * uy) / len2;
  const lo = Math.max(0, Math.min(t1, t2));
  const hi = Math.min(1, Math.max(t1, t2));
  if (hi - lo <= 1e-4) return null;
  const r = (v: number) => Math.round(v * 100) / 100;
  const lerp = (t: number): [number, number] => [r(ax + ux * t), r(ay + uy * t)];
  const out: Array<{ a: [number, number]; b: [number, number] }> = [];
  if (lo > 1e-4) out.push({ a: wall.a, b: lerp(lo) });
  if (1 - hi > 1e-4) out.push({ a: lerp(hi), b: wall.b });
  return out;
}

/* ------------------------------ 视线 ------------------------------ */

/** 状态里挡视线的那些 */
export const sightWalls = (walls: Record<string, Wall> | undefined): Wall[] => Object.values(walls ?? {}).filter(blocksSight);

/**
 * a 看不看得见 b（只看墙；光照、目盲、隐形不管）：a 占的每一格中心，连到 b 占的每一格的中心和四个内角，
 * 有一条线不碰挡视线的墙就看得见（墙先当无限高，飞到墙上面也挡）。
 */
export function lineOfSight(walls: Wall[], a: { x: number; y: number; s: number }, b: { x: number; y: number; s: number }): boolean {
  if (!walls.length) return true;
  const from: Pt[] = [], to: Pt[] = [];
  const na = Math.max(1, Math.round(a.s)), nb = Math.max(1, Math.round(b.s));
  for (let i = 0; i < na; i++) for (let j = 0; j < na; j++) from.push({ x: a.x + i + 0.5, y: a.y + j + 0.5 });
  for (let i = 0; i < nb; i++) {
    for (let j = 0; j < nb; j++) {
      const x = b.x + i, y = b.y + j;
      to.push({ x: x + 0.5, y: y + 0.5 }, { x: x + 0.15, y: y + 0.15 }, { x: x + 0.85, y: y + 0.15 }, { x: x + 0.15, y: y + 0.85 }, { x: x + 0.85, y: y + 0.85 });
    }
  }
  return from.some((p) => to.some((q) => !lineBlocked(walls, p, q)));
}

/** 将角度规范化回 [-π, π)，避免 ±π 附近射线排序错位产生尖刺伪影 */
const TWO_PI = Math.PI * 2;
function normAngle(a: number): number {
  let v = a;
  while (v >= Math.PI) v -= TWO_PI;
  while (v < -Math.PI) v += TWO_PI;
  return v;
}

/**
 * 从 origin 看出去能看到的范围（多边形，格子单位）：往每段墙去重后的端点两侧各打一条射线，取最近的交点，按规范化角度连起来。
 * bounds 是地图边框（也当墙）。墙不多（几百段以内）时够快。
 */
export function visibilityPolygon(origin: Pt, walls: Wall[], bounds: { x0: number; y0: number; x1: number; y1: number }): Pt[] {
  const { x0, y0, x1, y1 } = bounds;
  const ox = origin.x, oy = origin.y;
  // 预计算每条线段相对 origin 的偏移与向量，热循环零对象分配
  const segCount = 4 + walls.length;
  const sx = new Float64Array(segCount);
  const sy = new Float64Array(segCount);
  const ex = new Float64Array(segCount);
  const ey = new Float64Array(segCount);
  const numR = new Float64Array(segCount);

  const seenPts = new Set<string>();
  const angles: number[] = [];
  const addPoint = (px: number, py: number) => {
    const k = `${px || 0},${py || 0}`;
    if (seenPts.has(k)) return;
    seenPts.add(k);
    const t = Math.atan2(py - oy, px - ox);
    angles.push(normAngle(t - 1e-4), normAngle(t), normAngle(t + 1e-4));
  };
  const addSeg = (i: number, ax: number, ay: number, bx: number, by: number) => {
    const rx = ax - ox, ry = ay - oy;
    const vx = bx - ax, vy = by - ay;
    sx[i] = rx;
    sy[i] = ry;
    ex[i] = vx;
    ey[i] = vy;
    numR[i] = rx * vy - ry * vx;
    addPoint(ax, ay);
    addPoint(bx, by);
  };

  addSeg(0, x0, y0, x1, y0);
  addSeg(1, x1, y0, x1, y1);
  addSeg(2, x1, y1, x0, y1);
  addSeg(3, x0, y1, x0, y0);
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    addSeg(4 + i, w.a[0], w.a[1], w.b[0], w.b[1]);
  }

  const hits: Array<{ t: number; p: Pt }> = [];
  for (let ai = 0; ai < angles.length; ai++) {
    const t = angles[ai];
    const dx = Math.cos(t), dy = Math.sin(t);
    let best = Infinity;
    for (let i = 0; i < segCount; i++) {
      // 射线 origin + r·d 和线段 a + u·(b-a) 的交点
      const den = dx * ey[i] - dy * ex[i];
      if (Math.abs(den) < 1e-12) continue;
      const r = numR[i] / den;
      if (r <= 1e-9 || r >= best) continue;
      const u = (sx[i] * dy - sy[i] * dx) / den;
      if (u >= -1e-9 && u <= 1 + 1e-9) best = r;
    }
    if (best < Infinity) hits.push({ t, p: { x: ox + best * dx, y: oy + best * dy } });
  }
  hits.sort((m, n) => m.t - n.t);
  return hits.map((h) => h.p);
}

/** 点在不在多边形里（射线法） */
export function inPolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
