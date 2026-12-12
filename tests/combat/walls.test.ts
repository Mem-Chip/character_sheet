// 墙、门、窗：穿墙判断（斜着擦过墙角）、绕路、开关门、锁门、挡推离、能撤销
import { describe, expect, it } from 'vitest';
import {
  RuleBook, Session, createEncounter, inPolygon, lineOfSight, makeCombatant, makeView, nearWall, pathBlockedAt, pathFeet, routeAround, scriptedDice, sightWalls, moveWalls, stepBlocked, visibilityPolygon,
  type Positions, type RuleFile, type Wall,
} from '../../src/combat';
import { FILES, done, evs, goblin, pending, wizard, type Who } from './helpers';

const W = (a: [number, number], b: [number, number], kind: Wall['kind'] = 'wall', extra: Partial<Wall> = {}): Wall => ({ id: `w${a}${b}`, a, b, kind, ...extra });
const P = (x: number, y: number) => ({ x, y });

describe('穿墙判断', () => {
  // 格子 (0,0) 和 (1,0) 之间的竖墙
  const wall = W([1, 0], [1, 1]);

  it('横竖走：隔着墙就挡，墙旁边的格子不挡', () => {
    expect(stepBlocked([wall], P(0, 0), P(1, 0))).toBe(true);
    expect(stepBlocked([wall], P(1, 0), P(0, 0))).toBe(true);
    expect(stepBlocked([wall], P(0, 1), P(1, 1))).toBe(false);
    expect(stepBlocked([wall], P(0, 0), P(0, 1))).toBe(false);
  });

  it('斜着擦过墙的尽头能过；夹在拐角里过不去；斜穿一道长墙过不去', () => {
    // 从 (0,0) 斜到 (1,1)：可以先往下再往右，绕过墙的尽头
    expect(stepBlocked([wall], P(0, 0), P(1, 1))).toBe(false);
    // 拐角：竖墙 + 横墙在 (1,1) 相接，把 (0,0) 和 (1,1) 隔开
    const corner = [W([1, 0], [1, 1]), W([0, 1], [1, 1])];
    expect(stepBlocked(corner, P(0, 0), P(1, 1))).toBe(true);
    // 一道长墙从 (1,0) 到 (1,2)：斜着穿过去不行
    expect(stepBlocked([W([1, 0], [1, 2])], P(0, 0), P(1, 1))).toBe(true);
  });

  it('大型生物：身子任何一格穿墙都算', () => {
    // 2×2 站在 (0,0)，往右一格；墙只挡住下面那一行
    expect(stepBlocked([W([2, 1], [2, 2])], P(0, 0), P(1, 0), 2)).toBe(true);
    expect(stepBlocked([W([2, 1], [2, 2])], P(0, 0), P(1, 0), 1)).toBe(false);
  });

  it('自由移动（不在格点上）：按直线', () => {
    expect(stepBlocked([wall], P(0.2, 0), P(1.3, 0))).toBe(true);
    expect(stepBlocked([wall], P(0.2, 0.8), P(1.3, 1.1))).toBe(false);
  });

  it('开着的门不算墙；窗挡移动', () => {
    expect(pathBlockedAt([W([1, 0], [1, 1], 'window')], [P(0, 0), P(1, 0)])).toBe(1);
  });
});

describe('绕路', () => {
  it('墙挡在中间：从墙的尽头绕过去，距离按绕的路算', () => {
    // 竖墙 x=2，从 y=0 到 y=3；从 (0,0) 去 (4,0)
    const walls = [W([2, 0], [2, 3])];
    const r = routeAround(walls, P(0, 0), P(4, 0))!;
    expect(r[0]).toEqual(P(0, 0));
    expect(r[r.length - 1]).toEqual(P(4, 0));
    expect(pathBlockedAt(walls, r)).toBe(-1);
    // 墙上面那头离得近：(0,0)→(1,-1)→(2,-1)→(3,-1)→(4,0)，4 步 = 20 尺
    expect(pathFeet(r, '5')).toBe(20);
    // 5-10-5：两次斜走，第二次算 10 尺
    expect(pathFeet(routeAround(walls, P(0, 0), P(4, 0), 1, '5-10-5')!, '5-10-5')).toBe(25);
  });

  it('关死的房间：走不到', () => {
    const room = [W([1, 1], [3, 1]), W([3, 1], [3, 3]), W([3, 3], [1, 3]), W([1, 3], [1, 1])];
    expect(routeAround(room, P(0, 0), P(2, 2))).toBeNull();
    // 门开着就能进去
    const open = [...room.slice(0, 3), W([1, 3], [1, 1], 'door', { open: true })].filter((w) => !(w.kind === 'door' && w.open));
    expect(routeAround(open, P(0, 0), P(2, 2))).not.toBeNull();
  });
});

describe('站在门边', () => {
  it('门在棋子的边上、隔一格都算；隔两格不算', () => {
    const door = W([1, 0], [1, 1], 'door');
    expect(nearWall(door, { x: 0, y: 0, s: 1 })).toBe(true);
    expect(nearWall(door, { x: 2, y: 0, s: 1 })).toBe(true);
    expect(nearWall(door, { x: 3, y: 0, s: 1 })).toBe(false);
    expect(nearWall(door, { x: 0, y: 2, s: 1 })).toBe(true);
    expect(nearWall(door, { x: 0, y: 3, s: 1 })).toBe(false);
  });
});

const TEST: RuleFile = {
  entries: {
    'T:spell:看一眼': {
      actions: [{ id: 'cast', name: '看一眼', activation: 'action', tags: ['spell'], targeting: { type: 'creature', count: 1 },
        root: [{ kind: 'if', when: 'canSee(self, target)', then: [{ kind: 'note', text: '看得见' }], else: [{ kind: 'note', text: '看不见' }] }] }],
    },
    'T:spell:震波': {
      actions: [{ id: 'cast', name: '震波', activation: 'action', tags: ['spell'], targeting: { type: 'creature', count: 1 }, root: [{ kind: 'move', mode: 'push', ft: '20' }] }],
    },
  },
} as unknown as RuleFile;

function setup(cs: Who[], at: Record<string, [number, number]>, vision = false) {
  const dice = scriptedDice();
  const positions = { current: Object.fromEntries(Object.entries(at).map(([id, [x, y]]) => [id, { x, y, s: 1 }])) as Positions };
  const s = new Session(createEncounter('t'), { rules: new RuleBook([...FILES, TEST], []), diceFor: () => dice, positions: () => positions.current, vision: () => vision });
  for (const c of cs) done(s.dispatch({ type: 'addCombatant', combatant: makeCombatant({ id: c.id, kind: c.kind, side: c.side, hp: c.hp, view: makeView(c.view) }) }));
  done(s.dispatch({ type: 'startCombat', order: cs.map((c) => c.id) }));
  const sync = () => { for (const m of evs(s, 'moved')) positions.current[m.id] = { ...positions.current[m.id], ...m.to }; };
  return { s, positions, sync };
}
const path = (...xs: Array<[number, number]>) => xs.map(([x, y]) => ({ x, y }));
const only = (s: Session) => Object.values(s.state.walls ?? {});

describe('遭遇里的墙和门', () => {
  it('画墙、删墙都能撤销；路上有墙不让走', () => {
    const { s } = setup([wizard(), goblin('g', { speed: 30 }, 30)], { w: [0, 5], g: [0, 0] });
    done(s.dispatch({ type: 'setWalls', add: [{ a: [1, 0], b: [1, 3], kind: 'wall' }, { a: [2, 0], b: [2, 0], kind: 'wall' }] }));
    expect(only(s)).toHaveLength(1);   // 长度为 0 的不要
    done(s.dispatch({ type: 'nextTurn' }));
    const r = s.dispatch({ type: 'move', id: 'g', ft: 5, path: path([0, 0], [1, 0]) });
    expect(r.status).toBe('rejected');
    s.undo(2);
    expect(only(s)).toHaveLength(0);
  });

  it('门：关着挡路，开了能过；玩家的角色要站在门边、锁着的打不开、不能自己上锁', () => {
    const { s, positions } = setup([wizard(), goblin('g', { speed: 30 }, 30)], { w: [5, 5], g: [0, 0] });
    done(s.dispatch({ type: 'setWalls', add: [{ a: [1, 0], b: [1, 1], kind: 'door' }] }));
    const id = only(s)[0].id;
    // 法师离得远
    expect(s.dispatch({ type: 'door', id, by: 'w' }).status).toBe('rejected');
    positions.current.w = { x: 2, y: 0, s: 1 };
    done(s.dispatch({ type: 'door', id, by: 'w' }));
    expect(s.state.walls![id].open).toBe(true);
    expect(s.dispatch({ type: 'door', id, by: 'w', locked: true }).status).toBe('rejected');
    // DM 关上并锁住：玩家打不开
    done(s.dispatch({ type: 'door', id, open: false, locked: true }));
    expect(s.dispatch({ type: 'door', id, by: 'w' }).status).toBe('rejected');
    done(s.dispatch({ type: 'door', id, open: true, locked: false }));
    done(s.dispatch({ type: 'nextTurn' }));
    done(s.dispatch({ type: 'move', id: 'g', ft: 5, path: path([0, 0], [1, 0]) }));
  });

  it('推离碰到墙就停', () => {
    const { s, sync, positions } = setup([wizard({ sources: ['T:spell:震波'] }), goblin('g', {}, 30)], { w: [0, 0], g: [1, 0] });
    done(s.dispatch({ type: 'setWalls', add: [{ a: [3, -2], b: [3, 2], kind: 'wall' }] }));
    done(s.dispatch({ type: 'useAction', actor: 'w', action: 'T:spell:震波#cast', targets: ['g'] }));
    sync();
    expect(positions.current.g).toMatchObject({ x: 2, y: 0 });
  });
});

describe('视线', () => {
  const wall = W([2, -5], [2, 5]);

  it('隔着墙看不见；窗、开着的门不挡；探出墙角能看见', () => {
    const a = { x: 0, y: 0, s: 1 }, b = { x: 4, y: 0, s: 1 };
    expect(lineOfSight([], a, b)).toBe(true);
    expect(lineOfSight([wall], a, b)).toBe(false);
    // 墙只到 y=1：b 在墙的下面一点，从 a 斜着看得到它的一角
    expect(lineOfSight([W([2, -5], [2, 1])], a, { x: 4, y: 1, s: 1 })).toBe(true);
  });

  it('看得见的范围：墙后面的点不在里面，墙前面的在', () => {
    const poly = visibilityPolygon({ x: 0.5, y: 0.5 }, [wall], { x0: -10, y0: -10, x1: 10, y1: 10 });
    expect(inPolygon({ x: 1.5, y: 0.5 }, poly)).toBe(true);
    expect(inPolygon({ x: 3.5, y: 0.5 }, poly)).toBe(false);
    expect(inPolygon({ x: 1.5, y: 7.5 }, poly)).toBe(true);   // 墙下面绕过去的地方
  });

  it('引擎：开了视线按墙自动答，没开照旧问人（或者按猜的答）；目盲还是问', () => {
    const run = (vision: boolean, walls: boolean) => {
      const { s } = setup([wizard({ sources: ['T:spell:看一眼'] }), goblin('g', {}, 30)], { w: [0, 0], g: [4, 0] }, vision);
      // 不用「猜」：答不了就停下来问（开着「用猜测」时会按猜的答、在日志里写一句假设）
      done(s.dispatch({ type: 'setSettings', settings: { useGuesses: false } }));
      if (walls) done(s.dispatch({ type: 'setWalls', add: [{ a: [2, -5], b: [2, 5], kind: 'wall' }] }));
      return { s, r: s.dispatch({ type: 'useAction', actor: 'w', action: 'T:spell:看一眼#cast', targets: ['g'] }) };
    };
    const note = (s: Session) => evs(s, 'note').map((n) => n.text).find((t) => String(t).startsWith('看'));
    let x = run(true, true);
    done(x.r);
    expect(note(x.s)).toBe('看不见');
    x = run(true, false);
    done(x.r);
    expect(note(x.s)).toBe('看得见');
    x = run(false, true);
    expect(pending(x.r)).toMatchObject({ questions: [{ text: expect.stringContaining('能看见') }] });
    // 目盲的法师：地图说看得见也要问
    const { s } = setup([wizard({ sources: ['T:spell:看一眼'] }), goblin('g', {}, 30)], { w: [0, 0], g: [4, 0] }, true);
    done(s.dispatch({ type: 'applyEffect', to: 'w', template: 'XPHB:condition:目盲' }));
    done(s.dispatch({ type: 'setSettings', settings: { useGuesses: false } }));
    expect(pending(s.dispatch({ type: 'useAction', actor: 'w', action: 'T:spell:看一眼#cast', targets: ['g'] }))).toMatchObject({ questions: [{ text: expect.stringContaining('能看见') }] });
  });
});

describe('矮墙', () => {
  it('不挡移动、不挡视线', () => {
    const walls = { l: W([1, -5], [1, 5], 'low') };
    expect(stepBlocked(moveWalls(walls), P(0, 0), P(1, 0))).toBe(false);
    expect(sightWalls(walls)).toHaveLength(0);
  });
});
