// 空间几何与光照/移动性能优化专项单测：segHit/A*/visibilityPolygon、LightEnv 预计算标记、大区域 inZone 与 travel 合并 reachChanges
import { describe, expect, it } from 'vitest';
import {
  RuleBook, Session, createEncounter, inPolygon, lightEnv, lightMatters, lineBlocked, magicDarkBetween,
  makeCombatant, makeView, pathBlockedAt, pathFeet, routeAround, scriptedDice, segHit, stepBlocked,
  visibilityPolygon, type Positions, type RuleFile, type Wall, type Zone,
} from '../../src/combat';
import { FILES, done, evs, fighter, goblin, pending, wizard, type Who } from './helpers';

const W = (a: [number, number], b: [number, number], kind: Wall['kind'] = 'wall', extra: Partial<Wall> = {}): Wall =>
  ({ id: `w${a[0]}_${a[1]}_${b[0]}_${b[1]}`, a, b, kind, ...extra });
const P = (x: number, y: number) => ({ x, y });
const mkZone = (cells: string[], extra: Partial<Zone> = {}): Zone => ({
  id: 'z', name: '测试区域', cells, source: null, entryKey: 'zone', on: [], do: [], affects: 'all',
  oncePerTurn: true, confirm: false, link: null, untilRound: null, hits: {}, ...extra,
});

describe('walls：segHit / lineBlocked 零分配与 AABB 剪枝', () => {
  it('不相交、规范交叉、端点接触、共线重叠与 proper 语义保持一致', () => {
    // 远距离 AABB 直接剪枝
    expect(segHit(P(0, 0), P(1, 1), P(10, 10), P(12, 12))).toBe(false);
    expect(segHit(P(0, 0), P(2, 0), P(0, 5), P(2, 5))).toBe(false);
    // 规范交叉
    expect(segHit(P(0, 0), P(2, 2), P(0, 2), P(2, 0), true)).toBe(true);
    expect(segHit(P(0, 0), P(2, 2), P(0, 2), P(2, 0), false)).toBe(true);
    // T 形触点：proper=true 不算，proper=false 算
    expect(segHit(P(0, 0), P(2, 0), P(1, 0), P(1, 2), true)).toBe(false);
    expect(segHit(P(0, 0), P(2, 0), P(1, 0), P(1, 2), false)).toBe(true);
    // 端点相接
    expect(segHit(P(0, 0), P(1, 1), P(1, 1), P(2, 0), true)).toBe(false);
    expect(segHit(P(0, 0), P(1, 1), P(1, 1), P(2, 0), false)).toBe(true);
    // 共线重叠 vs 共线分离
    expect(segHit(P(0, 0), P(3, 0), P(2, 0), P(5, 0), false)).toBe(true);
    expect(segHit(P(0, 0), P(3, 0), P(2, 0), P(5, 0), true)).toBe(false);
    expect(segHit(P(0, 0), P(1, 0), P(2, 0), P(3, 0), false)).toBe(false);
    // lineBlocked 多墙检测
    const walls = [W([5, 0], [5, 5]), W([10, 0], [10, 5])];
    expect(lineBlocked(walls, P(0, 2), P(4, 2))).toBe(false);
    expect(lineBlocked(walls, P(0, 2), P(6, 2))).toBe(true);
  });
});

/** 纯 Dijkstra 参考实现（仅单测对照用，验证 A* 启发函数不破坏任何最短路最优性） */
function refDijkstraFeet(walls: Wall[], from: { x: number; y: number }, to: { x: number; y: number }, s: number, diagonal: '5' | '5-10-5' | 'free', margin = 12): number | null {
  const x0 = Math.min(from.x, to.x) - margin, x1 = Math.max(from.x, to.x) + margin;
  const y0 = Math.min(from.y, to.y) - margin, y1 = Math.max(from.y, to.y) + margin;
  const W = x1 - x0 + 1, H = y1 - y0 + 1;
  const alt = diagonal === '5-10-5';
  const idx = (x: number, y: number, par: number) => ((y - y0) * W + (x - x0)) * (alt ? 2 : 1) + par;
  const dist = new Float64Array(W * H * (alt ? 2 : 1)).fill(Infinity);
  const prev = new Int32Array(dist.length).fill(-1);
  const q: Array<[number, number]> = [[0, idx(from.x, from.y, 0)]];
  dist[q[0][1]] = 0;
  let goal = -1;
  while (q.length) {
    let bi = 0;
    for (let i = 1; i < q.length; i++) if (q[i][0] < q[bi][0]) bi = i;
    const [d, v] = q.splice(bi, 1)[0];
    if (d > dist[v]) continue;
    const par = alt ? v % 2 : 0;
    const c = alt ? (v - par) / 2 : v;
    const cx = (c % W) + x0, cy = Math.floor(c / W) + y0;
    if (cx === to.x && cy === to.y) { goal = v; break; }
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (!dx && !dy) continue;
        const nx = cx + dx, ny = cy + dy;
        if (nx < x0 || nx > x1 || ny < y0 || ny > y1) continue;
        if (stepBlocked(walls, { x: cx, y: cy }, { x: nx, y: ny }, s)) continue;
        const diag = dx !== 0 && dy !== 0;
        const cost = (!diag ? 5 : diagonal === 'free' ? 5 * Math.SQRT2 : alt ? (par ? 10 : 5) : 5) + (diag ? 0.001 : 0);
        const npar = alt && diag ? 1 - par : par;
        const nv = idx(nx, ny, npar);
        if (d + cost < dist[nv] - 1e-9) { dist[nv] = d + cost; prev[nv] = v; q.push([dist[nv], nv]); }
      }
    }
  }
  if (goal < 0) return null;
  const pts: Array<{ x: number; y: number }> = [];
  const start = idx(from.x, from.y, 0);
  for (let v = goal; v >= 0; v = prev[v]) {
    const c = alt ? Math.floor(v / 2) : v;
    pts.push({ x: (c % W) + x0, y: Math.floor(c / W) + y0 });
    if (v === start) break;
  }
  return pathFeet(pts.reverse(), diagonal);
}

describe('walls：routeAround A* 最优性与 AABB 墙体快筛', () => {
  it('U 型障碍、错位走廊与远离干扰墙下，三种斜向规则（5 / 5-10-5 / free）与纯 Dijkstra 最短路完全一致', () => {
    const cases: Array<{ walls: Wall[]; from: { x: number; y: number }; to: { x: number; y: number }; s: number }> = [
      {
        // U 型墙 + 远离搜索区域的干扰墙（验证 AABB 快筛不影响边界结果）
        walls: [W([3, 1], [3, 6]), W([3, 1], [6, 1]), W([3, 6], [6, 6]), W([100, 100], [120, 100]), W([-100, -100], [-100, -80])],
        from: P(1, 3), to: P(5, 3), s: 1,
      },
      {
        // 错位挡板：迫使多次交替斜走，检验 5-10-5 奇偶状态启发函数的最优性
        walls: [W([2, 0], [2, 4]), W([5, 2], [5, 7])],
        from: P(0, 2), to: P(7, 4), s: 1,
      },
      {
        // 紧贴墙端的大体型（2×2）绕路
        walls: [W([2, 0], [2, 2])],
        from: P(0, 0), to: P(3, 0), s: 2,
      },
    ];
    for (const tc of cases) {
      for (const diag of ['5', '5-10-5', 'free'] as const) {
        const r = routeAround(tc.walls, tc.from, tc.to, tc.s, diag, 10);
        const ref = refDijkstraFeet(tc.walls, tc.from, tc.to, tc.s, diag, 10);
        expect(r).not.toBeNull();
        expect(r![0]).toEqual(tc.from);
        expect(r![r!.length - 1]).toEqual(tc.to);
        expect(pathBlockedAt(tc.walls, r!, tc.s)).toBe(-1);
        expect(pathFeet(r!, diag)).toBe(ref);
      }
    }
  });

  it('5-10-5 规则下绕墙角精确找到 25 尺最短路', () => {
    const walls = [W([2, 0], [2, 2])];
    const r = routeAround(walls, P(0, 1), P(4, 1), 1, '5-10-5')!;
    expect(pathBlockedAt(walls, r)).toBe(-1);
    expect(pathFeet(r, '5-10-5')).toBe(25);
  });

  it('大型生物（2×2）在搜索盒边界贴墙时 AABB 快筛不会漏掉紧贴边界的墙', () => {
    const walls = [W([2, 0], [2, 2])];
    const r = routeAround(walls, P(0, 0), P(2, 0), 2, '5', 6)!;
    expect(r).not.toBeNull();
    expect(pathBlockedAt(walls, r, 2)).toBe(-1);
    expect(stepBlocked(walls, P(0, 0), P(1, 0), 2)).toBe(true);
  });
});

describe('walls：visibilityPolygon 端点去重与 ±π 角度规范化', () => {
  it('闭合折线房间的共享端点去重，射线数量减半', () => {
    // 四面墙围成封闭正方形房间（4 个共享角点）+ 外框（4 个共享角点）= 8 个唯一顶点 → 24 条射线
    const room = [
      W([0, 0], [4, 0]), W([4, 0], [4, 4]), W([4, 4], [0, 4]), W([0, 4], [0, 0]),
    ];
    const poly = visibilityPolygon({ x: 2, y: 2 }, room, { x0: -10, y0: -10, x1: 10, y1: 10 });
    expect(poly.length).toBe(24);
    expect(inPolygon({ x: 1, y: 1 }, poly)).toBe(true);
    expect(inPolygon({ x: 3.5, y: 3.5 }, poly)).toBe(true);
    expect(inPolygon({ x: 5, y: 2 }, poly)).toBe(false);
    expect(inPolygon({ x: -1, y: 2 }, poly)).toBe(false);
  });

  it('正左侧（±π 附近）墙体端点不产生错序尖刺伪影', () => {
    // 观察者在 (0, 0)，正左侧 (-2, 0) 处有一道墙的端点（atan2 = +π），其上方和下方均有障碍
    const origin = { x: 0, y: 0 };
    const walls = [
      W([-2, 0], [-2, 3]),    // 端点正好落在正左侧 y=0, x<0
      W([-4, -3], [-4, 0]),   // 另一道墙端点也在正左侧 y=0, x<0
    ];
    const poly = visibilityPolygon(origin, walls, { x0: -10, y0: -10, x1: 10, y1: 10 });
    // 验证所有顶点按规范化角度 [-π, π) 单调非降排列（无跨 ±π 错位回折）
    const angs = poly.map((p) => {
      let a = Math.atan2(p.y - origin.y, p.x - origin.x);
      if (a >= Math.PI - 1e-12) a -= Math.PI * 2;
      return a;
    });
    for (let i = 1; i < angs.length; i++) {
      expect(angs[i]).toBeGreaterThanOrEqual(angs[i - 1] - 1e-6);
    }
    // 正左侧各区域的可见性判定准确：(-1, 0.5) 可见，(-3, 1.5) 被 [-2,0]-[-2,3] 挡住不可见，(-3, -1.5) 可见，(-6, -1.5) 被 [-4,-3]-[-4,0] 挡住不可见
    expect(inPolygon({ x: -1, y: 0.5 }, poly)).toBe(true);
    expect(inPolygon({ x: -3, y: 1.5 }, poly)).toBe(false);
    expect(inPolygon({ x: -3, y: -1.5 }, poly)).toBe(true);
    expect(inPolygon({ x: -6, y: -1.5 }, poly)).toBe(false);
  });
});

describe('light：LightEnv 预计算 hasMagicDark / hasDark', () => {
  it('正确记录并驱动 lightMatters 与 magicDarkBetween', () => {
    const plain = lightEnv({}, null, { ambient: 'bright', lights: [] });
    expect(plain.hasMagicDark).toBe(false);
    expect(plain.hasDark).toBe(false);
    expect(lightMatters(plain)).toBe(false);
    expect(magicDarkBetween({ x: 0, y: 0, s: 1 }, { x: 3, y: 0, s: 1 }, plain)).toBe(false);

    // 空格子区域不应误置标记
    const emptyMd = lightEnv({ zones: { z: mkZone([], { light: 'magicDark' }) } }, null, { ambient: 'bright', lights: [] });
    expect(emptyMd.hasMagicDark).toBe(false);
    expect(lightMatters(emptyMd)).toBe(false);

    // 微光区域在明亮环境下不影响可见性
    const dimZone = lightEnv({ zones: { z: mkZone(['1,0'], { light: 'dim' }) } }, null, { ambient: 'bright', lights: [] });
    expect(dimZone.hasDark).toBe(false);
    expect(dimZone.hasMagicDark).toBe(false);
    expect(lightMatters(dimZone)).toBe(false);

    // 普通黑暗区域
    const darkZone = lightEnv({ zones: { z: mkZone(['1,0'], { light: 'dark' }) } }, null, { ambient: 'bright', lights: [] });
    expect(darkZone.hasDark).toBe(true);
    expect(darkZone.hasMagicDark).toBe(false);
    expect(lightMatters(darkZone)).toBe(true);
    expect(magicDarkBetween({ x: 0, y: 0, s: 1 }, { x: 3, y: 0, s: 1 }, darkZone)).toBe(false);

    // 魔法黑暗区域
    const mdZone = lightEnv({ zones: { z: mkZone(['2,0'], { light: 'magicDark' }) } }, null, { ambient: 'bright', lights: [] });
    expect(mdZone.hasMagicDark).toBe(true);
    expect(mdZone.hasDark).toBe(false);
    expect(lightMatters(mdZone)).toBe(true);
    expect(magicDarkBetween({ x: 0, y: 0, s: 1 }, { x: 4, y: 0, s: 1 }, mdZone)).toBe(true);
    expect(magicDarkBetween({ x: 0, y: 3, s: 1 }, { x: 4, y: 3, s: 1 }, mdZone)).toBe(false);
  });
});

const SPACE_TEST: RuleFile = {
  entries: {
    'T:长柄': {
      name: '长柄',
      actions: [{
        id: 'brace', name: '长柄', activation: 'reaction', trigger: { on: 'enteredReach', role: 'target', aim: 'actor' },
        root: [{ kind: 'damage', dice: '4', type: '穿刺', to: 'target' }],
      }],
    },
    'T:大区域': {
      name: '大区域',
      actions: [{
        id: 'cast', name: '大区域', activation: 'action', tags: ['spell'], targeting: { type: 'area' },
        root: [{ kind: 'zone', on: ['enter', 'leave'], do: [{ kind: 'damage', dice: '3', type: '寒冷' }] }],
      }],
    },
  },
} as unknown as RuleFile;

function setupSpace(cs: Who[], at: Record<string, [number, number]>) {
  const dice = scriptedDice();
  const positions = { current: Object.fromEntries(Object.entries(at).map(([id, [x, y]]) => [id, { x, y, s: 1 }])) as Positions };
  const s = new Session(createEncounter('sp'), { rules: new RuleBook([...FILES, SPACE_TEST], []), diceFor: () => dice, positions: () => positions.current });
  for (const c of cs) done(s.dispatch({ type: 'addCombatant', combatant: makeCombatant({ id: c.id, kind: c.kind, side: c.side, hp: c.hp, view: makeView(c.view) }) }));
  const sync = () => { for (const m of evs(s, 'moved')) positions.current[m.id] = { ...positions.current[m.id], ...m.to }; };
  return { s, dice, positions, sync };
}

describe('space：大区域 Set 缓存与 travel 合并 reachChanges', () => {
  it('大区域（> 8 格）进入、内部移动、离开以及 relocateZone 均正确生效', () => {
    // 10×10 = 100 格大区域 [2..11] × [0..9]
    const cells: string[] = [];
    for (let x = 2; x <= 11; x++) for (let y = 0; y <= 9; y++) cells.push(`${x},${y}`);
    const { s, sync } = setupSpace([wizard({ sources: ['T:大区域'] }), goblin('g', { speed: 30 }, 30)], { w: [0, 5], g: [0, 0] });
    done(s.dispatch({ type: 'startCombat', order: ['w', 'g'] }));
    done(s.dispatch({ type: 'useAction', actor: 'w', action: 'T:大区域#cast', targets: [], area: { cells } }));
    done(s.dispatch({ type: 'nextTurn' }));
    // 进入大区域 (0,0)→(1,0)→(2,0)→(3,0)：在 (2,0) 触发一次 enter（-3）
    done(s.dispatch({ type: 'move', id: 'g', ft: 15, path: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }] }));
    sync();
    expect(s.state.combatants.g.live.hp).toBe(27);
    // 挪动区域使地精离开大区域（触发 leave，同一回合 oncePerTurn 不重复扣血），下回合再移回覆盖 (3,0) 触发 enter（-3）
    const zid = Object.keys(s.state.zones!)[0];
    const movedCells: string[] = [];
    for (let x = 20; x <= 29; x++) for (let y = 0; y <= 9; y++) movedCells.push(`${x},${y}`);
    done(s.dispatch({ type: 'moveZone', id: zid, cells: movedCells }));
    done(s.dispatch({ type: 'nextTurn' }));
    done(s.dispatch({ type: 'nextTurn' }));
    done(s.dispatch({ type: 'moveZone', id: zid, cells }));
    expect(s.state.combatants.g.live.hp).toBe(24);
  });

  it('同一步同时离开 A 的触及并进入 B 的触及：合并 reachChanges 后两者均正常触发，且被借机打倒时不触发 enteredReach', () => {
    // f1 在 (0,0)，f2（带长柄 enteredReach）在 (3,0)，地精在 (1,0) 往 (2,0) 走一步：
    // 这一步同时离开 f1 的 5 尺触及，并进入 f2 的 5 尺触及
    const a = setupSpace([fighter({ name: '战士甲' }, 'f1'), fighter({ name: '战士乙', sources: ['T:长柄'] }, 'f2'), goblin('g', { speed: 30 }, 30)], { f1: [0, 0], f2: [3, 0], g: [1, 0] });
    done(a.s.dispatch({ type: 'startCombat', order: ['g', 'f1', 'f2'] }));
    // 第一步先问 f1 要不要借机攻击，f1 放弃
    const d1 = pending(a.s.dispatch({ type: 'move', id: 'g', ft: 5, path: [{ x: 1, y: 0 }, { x: 2, y: 0 }] }));
    expect(d1.to).toBe('f1');
    // f1 放弃后，进入 f2 的触及范围：应问 f2 要不要长柄反击
    const d2 = pending(a.s.decide([]));
    expect(d2.to).toBe('f2');
    expect(d2.prompt).toContain('进入了');
    done(a.s.decide([d2.options.find((o) => o.label.includes('长柄'))!.id]));
    expect(a.s.state.combatants.g.live.hp).toBe(26);
    expect(evs(a.s, 'enteredReach').map((e) => e.of)).toEqual(['f2']);

    // 若 f1 借机攻击直接把地精打倒（hp=5），不应再触发 f2 的 enteredReach
    const b = setupSpace([fighter({ name: '战士甲' }, 'f1'), fighter({ name: '战士乙', sources: ['T:长柄'] }, 'f2'), goblin('g', { speed: 30 }, 5)], { f1: [0, 0], f2: [3, 0], g: [1, 0] });
    done(b.s.dispatch({ type: 'startCombat', order: ['g', 'f1', 'f2'] }));
    const db1 = pending(b.s.dispatch({ type: 'move', id: 'g', ft: 5, path: [{ x: 1, y: 0 }, { x: 2, y: 0 }] }));
    b.dice.push(15, 4);
    const db2 = b.s.decide([db1.options.find((o) => o.label.includes('借机攻击'))!.id]);
    const final = db2.status === 'pending' && db2.decision.prompt.includes('用哪件武器')
      ? b.s.decide([db2.decision.options.find((o) => o.label === '长剑')!.id])
      : db2;
    done(final);
    expect(b.s.state.combatants.g.live.hp).toBe(0);
    expect(evs(b.s, 'enteredReach')).toHaveLength(0);
  });
});
