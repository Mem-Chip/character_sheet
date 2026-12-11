// 地图：借机攻击、推离、区域（法术留下的、DM 画的）、「附近的人开始回合时」
import { describe, expect, it } from 'vitest';
import { RuleBook, Session, cellsOf, createEncounter, difficultExtra, gridFeet, gridFeet3, gridSpatial, lineCells, makeCombatant, makeView, pathFeet, scriptedDice, type Positions, type RuleFile } from '../../src/combat';
import { FILES, done, evs, fighter, goblin, last, pending, wizard, type Who } from './helpers';

import type { DispatchResult } from '../../src/combat';
/** 借机攻击会问用哪件武器（武器 + 徒手打击）：答长剑 */
const withSword = (s: { decide: (v: unknown) => DispatchResult }, r: DispatchResult): DispatchResult =>
  r.status === 'pending' && r.decision.prompt.includes('用哪件武器') ? s.decide([r.decision.options.find((o) => o.label === '长剑')!.id]) : r;


const TEST: RuleFile = {
  entries: {
    'T:spell:震波': {
      actions: [{
        id: 'cast', name: '震波', activation: 'action', tags: ['spell'], targeting: { type: 'creature', count: 1 },
        root: [{ kind: 'move', mode: 'push', ft: '10' }],
      }],
    },
    'T:spell:勾索': {
      actions: [{
        id: 'cast', name: '勾索', activation: 'action', tags: ['spell'], targeting: { type: 'creature', count: 1 },
        root: [{ kind: 'move', mode: 'pull', ft: '30' }],
      }],
    },
    // 专注的范围法术：进入或在里面开始回合，受 5 点火焰伤害
    'T:spell:火墙': {
      actions: [{
        id: 'cast', name: '火墙', activation: 'action', tags: ['spell'], targeting: { type: 'area' }, concentration: { minutes: 1 },
        root: [{ kind: 'zone', on: ['enter', 'turnStart'], do: [{ kind: 'damage', dice: '5', type: '火焰' }] }],
      }],
    },
    // 敌人在 10 尺内开始回合：受 2 点伤害
    'T:荆棘光环': {
      triggers: [{ id: 'aura', label: '荆棘光环', on: 'turnStarted', role: 'enemy', when: 'dist(self, target) <= 10', do: [{ kind: 'damage', dice: '2', type: '穿刺' }] }],
    },
  },
} as unknown as RuleFile;

function setupM(cs: Who[], at: Record<string, [number, number]>) {
  const dice = scriptedDice();
  const positions = { current: Object.fromEntries(Object.entries(at).map(([id, [x, y]]) => [id, { x, y, s: 1 }])) as Positions };
  const s = new Session(createEncounter('t'), { rules: new RuleBook([...FILES, TEST], []), diceFor: () => dice, positions: () => positions.current });
  for (const c of cs) done(s.dispatch({ type: 'addCombatant', combatant: makeCombatant({ id: c.id, kind: c.kind, side: c.side, hp: c.hp, view: makeView(c.view) }) }));
  // 服务器做的事：引擎发了 moved 就改地图
  const sync = () => { for (const m of evs(s, 'moved')) positions.current[m.id] = { ...positions.current[m.id], ...m.to }; };
  return { s, dice, positions, sync };
}
const hp = (s: Session, id: string) => s.state.combatants[id].live.hp;
const path = (...xs: Array<[number, number]>) => xs.map(([x, y]) => ({ x, y }));

describe('借机攻击', () => {
  it('离开战士的触及范围：问战士要不要打；打了用掉反应', () => {
    const { s, dice } = setupM([fighter(), goblin('g', { speed: 30 }, 30)], { f: [0, 0], g: [1, 0] });
    done(s.dispatch({ type: 'startCombat', order: ['g', 'f'] }));
    const d = pending(s.dispatch({ type: 'move', id: 'g', ft: 10, path: path([1, 0], [2, 0], [3, 0]) }));
    expect(d.to).toBe('f');
    // 借机攻击是规则数据里的反应：和别的「离开触及范围时」能力在同一个决定里问；再问用哪件武器（长剑 / 徒手打击）
    expect(d.prompt).toContain('离开了');
    expect(d.options.map((o) => o.label)).toContain('战士：借机攻击');
    dice.push(15, 4);
    done(withSword(s, s.decide([d.options.find((o) => o.label === '战士：借机攻击')!.id])));
    expect(hp(s, 'g')).toBe(30 - 7);
    expect(s.state.combatants.f.economy.reaction).toBe(0);
    expect(last(s, 'moved').to).toEqual({ x: 3, y: 0 });
  });

  it('打倒了就停在原地；撤离了不会被打', () => {
    const a = setupM([fighter(), goblin('g', {}, 5)], { f: [0, 0], g: [1, 0] });
    done(a.s.dispatch({ type: 'startCombat', order: ['g', 'f'] }));
    const d = pending(a.s.dispatch({ type: 'move', id: 'g', ft: 10, path: path([1, 0], [2, 0], [3, 0]) }));
    a.dice.push(15, 4);
    done(withSword(a.s, a.s.decide([d.options.find((o) => o.label === '战士：借机攻击')!.id])));
    expect(hp(a.s, 'g')).toBe(0);
    expect(evs(a.s, 'moved')).toHaveLength(0);

    const b = setupM([fighter(), goblin('g', {}, 30)], { f: [0, 0], g: [1, 0] });
    done(b.s.dispatch({ type: 'startCombat', order: ['g', 'f'] }));
    done(b.s.dispatch({ type: 'useAction', actor: 'g', action: 'XPHB:action:撤离#use', targets: [] }));
    done(b.s.dispatch({ type: 'move', id: 'g', ft: 10, path: path([1, 0], [2, 0], [3, 0]) }));
    expect(last(b.s, 'moved').to).toEqual({ x: 3, y: 0 });
  });

  it('在触及范围里走动不算离开', () => {
    const { s } = setupM([fighter(), goblin('g', {}, 30)], { f: [1, 1], g: [0, 0] });
    done(s.dispatch({ type: 'startCombat', order: ['g', 'f'] }));
    done(s.dispatch({ type: 'move', id: 'g', ft: 5, path: path([0, 0], [1, 0]) }));
  });

  it('电爪命中后：目标直到自己下回合开始不能借机攻击', () => {
    const { s, dice } = setupM([wizard({ sources: ['XPHB:spell:电爪'] }), fighter()], { w: [0, 0], f: [1, 0] });
    done(s.dispatch({ type: 'startCombat', order: ['w', 'f'] }));
    dice.push(15, 5); // 命中战士，造成闪电伤害并贴上「电爪：不能借机攻击」
    done(s.dispatch({ type: 'useAction', actor: 'w', action: 'XPHB:spell:电爪#cast', targets: ['f'] }));
    expect(Object.values(s.state.effects).filter((e) => e.bearer === 'f').map((e) => e.name)).toContain('电爪：不能借机攻击');
    // 法师离开战士触及范围：战士不能借机攻击，直接完成移动
    done(s.dispatch({ type: 'move', id: 'w', ft: 10, path: path([0, 0], [0, 1], [0, 2]) }));
    expect(last(s, 'moved').to).toEqual({ x: 0, y: 2 });
  });
});

describe('日志回放 replayTo', () => {
  it('重放到任意历史事务步，还原当时的生命值和回合状态', () => {
    const { s, dice } = setupM([fighter(), goblin('g', {}, 30)], { f: [0, 0], g: [1, 0] });
    done(s.dispatch({ type: 'startCombat', order: ['f', 'g'] }));
    const nStart = s.transactions.length;
    dice.push(15, 6);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: 'weapon:ls', targets: ['g'] })); // 6+3=9 伤害
    const nHit = s.transactions.length;
    done(s.dispatch({ type: 'nextTurn' }));
    expect(hp(s, 'g')).toBe(21);
    expect(s.state.order[s.state.turnIndex]).toBe('g');

    const atStart = s.replayTo(nStart);
    expect(hp(atStart, 'g')).toBe(30);
    expect(atStart.state.order[atStart.state.turnIndex]).toBe('f');

    const afterHit = s.replayTo(nHit);
    expect(hp(afterHit, 'g')).toBe(21);
    expect(afterHit.state.order[afterHit.state.turnIndex]).toBe('f');
  });
});

describe('推离 / 拉近', () => {
  it('推离 10 尺：沿连线走两格；被别的棋子挡住就停', () => {
    const a = setupM([wizard({ sources: ['T:spell:震波'] }), goblin('g', {}, 30)], { w: [0, 0], g: [1, 0] });
    done(a.s.dispatch({ type: 'useAction', actor: 'w', action: 'T:spell:震波#cast', targets: ['g'] }));
    expect(last(a.s, 'moved')).toMatchObject({ id: 'g', to: { x: 3, y: 0 }, forced: true });

    const b = setupM([wizard({ sources: ['T:spell:震波'] }), goblin('g', {}, 30), goblin('h')], { w: [0, 0], g: [1, 1], h: [3, 3] });
    done(b.s.dispatch({ type: 'useAction', actor: 'w', action: 'T:spell:震波#cast', targets: ['g'] }));
    expect(last(b.s, 'moved').to).toEqual({ x: 2, y: 2 });
  });

  it('拉近：拉到贴身为止', () => {
    const { s } = setupM([wizard({ sources: ['T:spell:勾索'] }), goblin('g', {}, 30)], { w: [0, 0], g: [5, 0] });
    done(s.dispatch({ type: 'useAction', actor: 'w', action: 'T:spell:勾索#cast', targets: ['g'] }));
    expect(last(s, 'moved').to).toEqual({ x: 1, y: 0 });
  });

  it('不在地图上：还是提示手动', () => {
    const { s } = setupM([wizard({ sources: ['T:spell:震波'] }), goblin('g')], { w: [0, 0] });
    done(s.dispatch({ type: 'useAction', actor: 'w', action: 'T:spell:震波#cast', targets: ['g'] }));
    expect(last(s, 'note').text).toMatch(/请在地图上移动/);
  });
});

describe('区域', () => {
  const wall = ['3,0', '3,1', '3,2'];

  it('法术留下的区域：走进去受伤害；同一回合再进不重复；下回合在里面开始又受一次；专注结束就消失', () => {
    const { s, sync } = setupM([wizard({ sources: ['T:spell:火墙'] }), goblin('g', { speed: 30 }, 30)], { w: [0, 5], g: [1, 1] });
    done(s.dispatch({ type: 'startCombat', order: ['w', 'g'] }));
    done(s.dispatch({ type: 'useAction', actor: 'w', action: 'T:spell:火墙#cast', targets: [], area: { cells: wall } }));
    expect(Object.values(s.state.zones!)).toHaveLength(1);
    done(s.dispatch({ type: 'nextTurn' }));
    done(s.dispatch({ type: 'move', id: 'g', ft: 15, path: path([1, 1], [2, 1], [3, 1], [4, 1]) }));
    sync();
    expect(hp(s, 'g')).toBe(25);
    done(s.dispatch({ type: 'move', id: 'g', ft: 5, path: path([4, 1], [3, 1]) }));
    sync();
    expect(hp(s, 'g')).toBe(25);
    done(s.dispatch({ type: 'nextTurn' }));
    done(s.dispatch({ type: 'nextTurn' }));   // 地精在火墙里开始回合
    expect(hp(s, 'g')).toBe(20);
    done(s.dispatch({ type: 'endConcentration', id: 'w' }));
    expect(Object.values(s.state.zones!)).toHaveLength(0);
  });

  it('被推进区域也算进入', () => {
    const { s } = setupM([wizard({ sources: ['T:spell:火墙', 'T:spell:震波'] }), goblin('g', {}, 30)], { w: [1, 1], g: [2, 1] });
    done(s.dispatch({ type: 'useAction', actor: 'w', action: 'T:spell:火墙#cast', targets: [], area: { cells: wall } }));
    done(s.dispatch({ type: 'useAction', actor: 'w', action: 'T:spell:震波#cast', targets: ['g'] }));
    expect(hp(s, 'g')).toBe(25);
  });

  it('DM 画的区域：每次生效前问 DM；说不就不生效；可以删', () => {
    const { s } = setupM([goblin('g', { speed: 30 }, 30)], { g: [0, 0] });
    done(s.dispatch({ type: 'startCombat', order: ['g'] }));
    done(s.dispatch({
      type: 'createZone',
      zone: { name: '酸池', cells: ['1,0'], on: ['enter'], do: [{ kind: 'damage', dice: '4', type: '强酸' }], affects: 'all', oncePerTurn: false, confirm: true },
    }));
    const d = pending(s.dispatch({ type: 'move', id: 'g', ft: 5, path: path([0, 0], [1, 0]) }));
    expect(d.to).toBe('dm');
    done(s.decide({ zone: false }));
    expect(hp(s, 'g')).toBe(30);
    pending(s.dispatch({ type: 'move', id: 'g', ft: 5, path: path([0, 0], [1, 0]) }));
    done(s.decide({ zone: true }));
    expect(hp(s, 'g')).toBe(26);
    done(s.dispatch({ type: 'removeZone', id: Object.keys(s.state.zones!)[0] }));
    expect(s.state.zones).toEqual({});
  });
});

describe('别人开始回合时', () => {
  it('敌人在 10 尺内开始回合：触发；远了不触发', () => {
    const { s, positions } = setupM([fighter({ sources: ['T:荆棘光环'] }), goblin('g', {}, 30), goblin('h', {}, 30)], { f: [0, 0], g: [2, 0], h: [5, 0] });
    done(s.dispatch({ type: 'startCombat', order: ['f', 'g', 'h'] }));
    done(s.dispatch({ type: 'nextTurn' }));
    done(s.dispatch({ type: 'nextTurn' }));
    expect(hp(s, 'g')).toBe(28);
    expect(hp(s, 'h')).toBe(30);
    expect(positions.current.f).toEqual({ x: 0, y: 0, s: 1 });
  });
});

describe('离地高度（棋子的 z，尺）', () => {
  const st = createEncounter('t');
  const d = (p: [number, number, number?], q: [number, number, number?], diagonal: '5' | '5-10-5' | 'free' = '5') =>
    gridSpatial({ a: { x: p[0], y: p[1], s: 1, z: p[2] }, b: { x: q[0], y: q[1], s: 1, z: q[2] } }, st, diagonal).distance('a', 'b');

  it('按格子：三个方向里最长的那个（2024 斜走也是 5 尺）', () => {
    expect(d([0, 0, 30], [0, 0])).toBe(30); // 正上方 30 尺
    expect(d([0, 0, 5], [0, 0])).toBe(5); // 头顶贴着
    expect(d([0, 0, 15], [4, 0])).toBe(20); // 水平更远：按水平
    expect(d([0, 0, 40], [2, 1])).toBe(40);
    expect(d([0, 0, 30], [0, 0, 30])).toBe(0); // 一样高、同一格
    expect(d([0, 0], [1, 0])).toBe(5); // 都在地面：和以前一样
  });

  it('交替 5 / 10 尺：另外两个方向每两格多 5 尺；自由移动按直线', () => {
    expect(gridFeet3(3, 0, 3, '5-10-5')).toBe(20);
    expect(gridFeet3(4, 2, 2, '5-10-5')).toBe(30);
    expect(d([0, 0, 30], [6, 0], '5-10-5')).toBe(45);
    // 自由移动：边到边直线 + 5 尺（正上方 30 尺 = 30；斜着 30、40 → 50）
    expect(d([0, 0, 30], [0, 0], 'free')).toBe(30);
    expect(d([0, 0, 30], [8, 0], 'free')).toBe(50);
  });
});

describe('自由移动（棋子不吸附格子）', () => {
  it('距离：边到边直线 + 5 尺，取整到 5 尺；贴着、斜贴都是 5 尺', () => {
    const st = createEncounter('t');
    const d = (p: [number, number, number?], q: [number, number, number?]) =>
      gridSpatial({ a: { x: p[0], y: p[1], s: p[2] ?? 1 }, b: { x: q[0], y: q[1], s: q[2] ?? 1 } }, st, 'free').distance('a', 'b');
    expect(d([0, 0], [1, 0])).toBe(5);
    expect(d([0, 0], [1, 1])).toBe(5);
    expect(d([0, 0], [1.3, 0.2])).toBe(5);
    expect(d([0, 0], [2, 0])).toBe(10);
    expect(d([0, 0], [6, 0])).toBe(30);
    expect(d([0, 0], [0.2, 0.1])).toBe(0);
    // 大型（2 格）正下方贴着
    expect(d([0, 0, 2], [0.5, 2])).toBe(5);
  });

  it('移动按直线量（取整到尺）；格子 / 路径在小数位置上照样能算', () => {
    expect(gridFeet(3, 4, 'free')).toBe(25);
    expect(pathFeet([{ x: 0, y: 0 }, { x: 3, y: 4 }, { x: 3, y: 5.5 }], 'free')).toBe(33);
    expect(cellsOf({ x: 1.5, y: 1, s: 1 }).sort()).toEqual(['1,1', '2,1']);
    expect(cellsOf({ x: 1.2, y: 0.9, s: 1 })).toEqual(['1,1']);
    expect(cellsOf({ x: 2, y: 3, s: 2 }).sort()).toEqual(['2,3', '2,4', '3,3', '3,4']);
    const p = lineCells({ x: 0.5, y: 0 }, { x: 3.2, y: 1.1 });
    expect(p[0]).toEqual({ x: 0.5, y: 0 });
    expect(p[p.length - 1]).toEqual({ x: 3.2, y: 1.1 });
    expect(p.length).toBe(4);
    // 困难地形：自由移动时按在里面走过的直线长度多花（不是每个采样点 5 尺）
    const rough = { difficult: ['1,0', '2,0'] };
    expect(difficultExtra(undefined, lineCells({ x: 0.4, y: 0 }, { x: 1.6, y: 0 }), 1, rough)).toBe(6);
    expect(difficultExtra(undefined, lineCells({ x: 0, y: 0 }, { x: 2, y: 0 }), 1, rough)).toBe(10);
  });

  it('引擎按自由移动量距离：斜对角 1.4 格的敌人在 5 尺触及内，走开会被借机攻击', () => {
    const dice = scriptedDice();
    const positions: Positions = { f: { x: 0, y: 0, s: 1 }, g: { x: 1.3, y: 1.1, s: 1 } };
    const s = new Session(createEncounter('t'), { rules: new RuleBook([...FILES, TEST], []), diceFor: () => dice, positions: () => positions, diagonal: () => 'free' });
    for (const c of [fighter(), goblin('g', { speed: 30 }, 30)]) done(s.dispatch({ type: 'addCombatant', combatant: makeCombatant({ id: c.id, kind: c.kind, side: c.side, hp: c.hp, view: makeView(c.view) }) }));
    done(s.dispatch({ type: 'startCombat', order: ['g', 'f'] }));
    const r = s.dispatch({ type: 'move', id: 'g', ft: 12, path: lineCells({ x: 1.3, y: 1.1 }, { x: 3.7, y: 1.1 }) });
    expect(r.status).toBe('pending');
    expect(s.state.combatants.g.economy.move).toBe(30);
  });
});
