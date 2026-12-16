/**
 * 掩护（2024 规则，格子上按 DMG 的判定法）：从攻击者所占空间的一个角（范围效果用它的原点），
 * 向目标所占的某一格的四个角各连一条线：被挡住 1～2 条 = 半身掩护（AC、敏捷豁免 +2），
 * 3 条 = 四分之三掩护（+5），4 条都被墙挡住 = 全身掩护（不能被直接指定，范围效果碰不到）。
 * 攻击者挑最有利的那个角、目标最有利的那一格。
 *
 * 挡线的：墙、关着的门、窗（和挡移动的一样；墙先当无限高）；别的生物、矮墙（最多给半身掩护：挡不住上半身）。
 * 线贴着墙走、擦过墙的端点、擦过生物的边不算挡（起止点往格子里收一点点，墙两头缩一点点）。
 * 坐标是格子单位（棋子左上角那一格 x / y，占 s 格）。
 */
import type { Wall } from './walls';
import { segHit } from './walls';

type Pt = { x: number; y: number };
type Box = { x: number; y: number; s: number };

export type CoverLevel = 0 | 2 | 5 | 'total';
export const COVER_CN: Record<Exclude<CoverLevel, 0>, string> = { 2: '半身掩护', 5: '四分之三掩护', total: '全身掩护' };
const RANK = (c: CoverLevel) => (c === 'total' ? 3 : c === 5 ? 2 : c === 2 ? 1 : 0);

const INSET = 1e-3;
const WALL_TRIM = 0.02;
const BODY_TRIM = 0.05;

/** 墙的自由端与拐角端缩一点（线擦过墙角不算挡）；两条共线相接的墙/关门接缝不缩，避免切墙后的直墙缝漏线 */
function trimmed(walls: Wall[]): Array<[Pt, Pt]> {
  const dirsAt = new Map<string, Array<[number, number]>>();
  const key = (x: number, y: number) => `${Math.round(x * 100)},${Math.round(y * 100)}`;
  const unitVec = (ax: number, ay: number, bx: number, by: number): [number, number] | null => {
    const len = Math.hypot(bx - ax, by - ay);
    return len <= 2 * WALL_TRIM ? null : [(bx - ax) / len, (by - ay) / len];
  };
  for (const w of walls) {
    const u = unitVec(w.a[0], w.a[1], w.b[0], w.b[1]);
    if (!u) continue;
    const ka = key(w.a[0], w.a[1]), kb = key(w.b[0], w.b[1]);
    (dirsAt.get(ka) ?? (dirsAt.set(ka, []), dirsAt.get(ka)!)).push(u);
    (dirsAt.get(kb) ?? (dirsAt.set(kb, []), dirsAt.get(kb)!)).push([-u[0], -u[1]]);
  }
  // 在端点 k 处是否存在反方向共线的另一段墙（点积 ≈ -1）
  const isCollinearSeam = (k: string, outDir: [number, number]) =>
    (dirsAt.get(k) ?? []).some(([dx, dy]) => dx * outDir[0] + dy * outDir[1] < -0.99);
  const out: Array<[Pt, Pt]> = [];
  for (const w of walls) {
    const ax = w.a[0], ay = w.a[1], bx = w.b[0], by = w.b[1];
    const u = unitVec(ax, ay, bx, by);
    if (!u) continue;
    const [ux, uy] = u;
    const trimA = isCollinearSeam(key(ax, ay), [ux, uy]) ? 0 : WALL_TRIM;
    const trimB = isCollinearSeam(key(bx, by), [-ux, -uy]) ? 0 : WALL_TRIM;
    out.push([{ x: ax + ux * trimA, y: ay + uy * trimA }, { x: bx - ux * trimB, y: by - uy * trimB }]);
  }
  return out;
}

/** 线段 p→q 穿不穿过方块（往里缩了一圈，擦边不算） */
function hitsBody(p: Pt, q: Pt, b: Box): boolean {
  const x0 = b.x + BODY_TRIM, y0 = b.y + BODY_TRIM, x1 = b.x + b.s - BODY_TRIM, y1 = b.y + b.s - BODY_TRIM;
  let t0 = 0, t1 = 1;
  const dx = q.x - p.x, dy = q.y - p.y;
  // Liang–Barsky：p·t ≤ q 的四个半平面依次裁线段
  const clip = (p: number, q: number) => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
    else { if (t < t0) return false; if (t < t1) t1 = t; }
    return true;
  };
  return clip(-dx, p.x - x0) && clip(dx, x1 - p.x) && clip(-dy, p.y - y0) && clip(dy, y1 - p.y) && t0 < t1;
}

/** 一个空间的角（格点），往空间中心收一点 */
function cornersOf(b: Box): Pt[] {
  const n = Math.max(1, Math.round(b.s));
  const cx = b.x + n / 2, cy = b.y + n / 2;
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= n; j++) {
      const x = b.x + i, y = b.y + j;
      out.push({ x: x + Math.sign(cx - x) * INSET, y: y + Math.sign(cy - y) * INSET });
    }
  }
  return out;
}

/**
 * from（攻击者的空间，或范围效果的原点）对 to 的掩护。walls = 挡移动的墙（moveWalls），
 * bodies = 中间可能挡着的生物（不含攻击者和目标自己），low = 矮墙
 */
export function coverBetween(walls: Wall[], bodies: Box[], from: Box | Pt, to: Box, low: Wall[] = []): CoverLevel {
  const ws = trimmed(walls);
  const ls = trimmed(low);
  if (!ws.length && !bodies.length && !ls.length) return 0;
  const starts = 's' in from ? cornersOf(from) : [from];
  const n = Math.max(1, Math.round(to.s));
  let best: CoverLevel = 'total';
  for (const c of starts) {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const x = to.x + i, y = to.y + j;
        const ends = [
          { x: x + INSET, y: y + INSET }, { x: x + 1 - INSET, y: y + INSET },
          { x: x + INSET, y: y + 1 - INSET }, { x: x + 1 - INSET, y: y + 1 - INSET },
        ];
        let byWall = 0, byAny = 0;
        for (const q of ends) {
          const w = ws.some(([a, b]) => segHit(c, q, a, b, true));
          if (w) byWall++;
          if (w || bodies.some((b) => hitsBody(c, q, b)) || ls.some(([a, b]) => segHit(c, q, a, b, true))) byAny++;
        }
        let lv: CoverLevel = byWall === 4 ? 'total' : byWall === 3 ? 5 : byWall > 0 ? 2 : 0;
        if (lv === 0 && byAny > 0) lv = 2;
        if (RANK(lv) < RANK(best)) best = lv;
        if (best === 0) return 0;
      }
    }
  }
  return best;
}
