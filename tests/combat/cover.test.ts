// 掩护：格子上按角连线判断（墙、生物）、攻击加 AC、敏捷豁免加值、全身掩护打不到 / 不受影响、神射手无视掩护、圣火术、关掉不算
import { describe, expect, it } from 'vitest';
import {
  RuleBook, Session, coverBetween, createEncounter, makeCombatant, makeView, scriptedDice,
  type Positions, type RuleFile, type Wall,
} from '../../src/combat';
import { FILES, done, evs, goblin, wizard, type Who } from './helpers';

const W = (a: [number, number], b: [number, number], kind: Wall['kind'] = 'wall'): Wall => ({ id: `w${a}${b}`, a, b, kind });
const box = (x: number, y: number, s = 1) => ({ x, y, s });

describe('掩护怎么判断', () => {
  const a = box(0, 0), b = box(4, 0);

  it('中间什么都没有：没有掩护；整道墙挡着：全身掩护', () => {
    expect(coverBetween([], [], a, b)).toBe(0);
    expect(coverBetween([W([2, -5], [2, 5])], [], a, b)).toBe('total');
  });

  it('墙挡住一部分：半身掩护；躲在墙角后面：四分之三掩护', () => {
    expect(coverBetween([W([2, 0], [2, 5])], [], a, b)).toBe(2);
    expect(coverBetween([W([3, -5], [3, 1]), W([3, 1], [6, 1])], [], box(0, 2), b)).toBe(5);
  });

  it('线贴着墙走不算挡；贴着墙站、隔着墙打还是全身掩护', () => {
    expect(coverBetween([W([0, 1], [6, 1])], [], a, b)).toBe(0);
    expect(coverBetween([W([1, -5], [1, 5])], [], a, b)).toBe('total');
  });

  it('中间的生物最多给半身掩护（大型的也一样）', () => {
    expect(coverBetween([], [box(2, 0)], a, b)).toBe(2);
    expect(coverBetween([], [box(2, -1, 3)], a, b)).toBe(2);
  });

  it('范围效果从原点算：原点在墙这边就没有掩护', () => {
    expect(coverBetween([W([2, -5], [2, 5])], [], { x: 3.5, y: 0.5 }, b)).toBe(0);
    expect(coverBetween([W([2, -5], [2, 5])], [], { x: 0.5, y: 0.5 }, b)).toBe('total');
  });

  it('矮墙：整道挡着也只给半身掩护；和墙一起取墙的', () => {
    const low = [W([2, -5], [2, 5], 'low')];
    expect(coverBetween([], [], a, b, low)).toBe(2);
    expect(coverBetween([W([3, -5], [3, 1]), W([3, 1], [6, 1])], [], box(0, 2), b, low)).toBe(5);
  });
});

const TEST: RuleFile = {
  entries: {
    'T:射': {
      actions: [{ id: 'shoot', name: '射', activation: 'action', tags: ['attack'], targeting: { type: 'creature', count: 1 },
        root: [{ kind: 'attack', bonus: '5', attack: { melee: false, ranged: true, weapon: true }, onHit: [{ kind: 'damage', dice: '1', type: '穿刺' }] }] }],
    },
    'T:爆': {
      actions: [{ id: 'cast', name: '爆', activation: 'action', tags: ['spell'], targeting: { type: 'creature', count: 3 },
        root: [{ kind: 'save', ability: 'dex', dc: '15', onFail: [{ kind: 'damage', dice: '1', type: '火焰' }] }] }],
    },
    'T:圣': {
      actions: [{ id: 'cast', name: '圣', activation: 'action', tags: ['spell'], targeting: { type: 'creature', count: 1 },
        root: [{ kind: 'save', ability: 'dex', dc: '15', ignoreCover: true, onFail: [{ kind: 'damage', dice: '1', type: '光耀' }] }] }],
    },
  },
} as unknown as RuleFile;

function setup(cs: Who[], at: Record<string, [number, number] | [number, number, number]>, cover = true) {
  // 骰子都掷 10（够用就行：这里只看加值和回执）
  const dice = scriptedDice(Array(40).fill(10));
  const positions = { current: Object.fromEntries(Object.entries(at).map(([id, [x, y, z]]) => [id, { x, y, s: 1, z }])) as Positions };
  const s = new Session(createEncounter('t'), { rules: new RuleBook([...FILES, TEST], []), diceFor: () => dice, positions: () => positions.current, cover: () => cover });
  for (const c of cs) done(s.dispatch({ type: 'addCombatant', combatant: makeCombatant({ id: c.id, kind: c.kind, side: c.side, hp: c.hp, view: makeView(c.view) }) }));
  done(s.dispatch({ type: 'startCombat', order: cs.map((c) => c.id) }));
  return s;
}
const shooter = (extra: string[] = []) => wizard({ sources: ['T:射', 'T:爆', 'T:圣', ...extra] });
const lastRoll = (s: Session) => evs(s, 'd20Rolled').at(-1);

describe('引擎里的掩护', () => {
  it('攻击：半身掩护目标 AC +2，回执上写着；四分之三 +5', () => {
    const s = setup([shooter(), goblin('g', {}, 30)], { w: [0, 0], g: [4, 0] });
    done(s.dispatch({ type: 'setWalls', add: [{ a: [2, 0], b: [2, 5], kind: 'wall' }] }));
    done(s.dispatch({ type: 'useAction', actor: 'w', action: 'T:射#shoot', targets: ['g'] }));
    const r = lastRoll(s);
    expect(r.vs).toBe(17);
    expect(r.mods.map((m: { label: string }) => m.label)).toContain('半身掩护');
    const s2 = setup([shooter(), goblin('g', {}, 30)], { w: [0, 2], g: [4, 0] });
    done(s2.dispatch({ type: 'setWalls', add: [{ a: [3, -5], b: [3, 1], kind: 'wall' }, { a: [3, 1], b: [6, 1], kind: 'wall' }] }));
    done(s2.dispatch({ type: 'useAction', actor: 'w', action: 'T:射#shoot', targets: ['g'] }));
    expect(lastRoll(s2).vs).toBe(20);
  });

  it('矮墙：不挡移动和视线，后面的人半身掩护；从高处 10 尺以上射下来不算', () => {
    const s = setup([shooter(), goblin('g', {}, 30)], { w: [0, 0], g: [4, 0] });
    done(s.dispatch({ type: 'setWalls', add: [{ a: [3, -5], b: [3, 5], kind: 'low' }] }));
    done(s.dispatch({ type: 'useAction', actor: 'w', action: 'T:射#shoot', targets: ['g'] }));
    expect(lastRoll(s).vs).toBe(17);
    const up = setup([shooter(), goblin('g', {}, 30)], { w: [0, 0, 10], g: [4, 0] });
    done(up.dispatch({ type: 'setWalls', add: [{ a: [3, -5], b: [3, 5], kind: 'low' }] }));
    done(up.dispatch({ type: 'useAction', actor: 'w', action: 'T:射#shoot', targets: ['g'] }));
    expect(lastRoll(up).vs).toBe(15);
  });

  it('全身掩护：打不到，整个动作退回', () => {
    const s = setup([shooter(), goblin('g', {}, 30)], { w: [0, 0], g: [4, 0] });
    done(s.dispatch({ type: 'setWalls', add: [{ a: [2, -5], b: [2, 5], kind: 'wall' }] }));
    const r = s.dispatch({ type: 'useAction', actor: 'w', action: 'T:射#shoot', targets: ['g'] });
    expect(r.status).toBe('rejected');
    expect(r.status === 'rejected' && r.reason).toContain('全身掩护');
  });

  it('神射手无视半身掩护；地图没开自动掩护时不算', () => {
    const s = setup([shooter(['XPHB:神射手']), goblin('g', {}, 30)], { w: [0, 0], g: [4, 0] });
    done(s.dispatch({ type: 'setWalls', add: [{ a: [2, 0], b: [2, 5], kind: 'wall' }] }));
    done(s.dispatch({ type: 'useAction', actor: 'w', action: 'T:射#shoot', targets: ['g'] }));
    expect(lastRoll(s).vs).toBe(15);
    expect(lastRoll(s).mods.map((m: { label: string }) => m.label)).toContain('神射手：无视掩护');
    const off = setup([shooter(), goblin('g', {}, 30)], { w: [0, 0], g: [4, 0] }, false);
    done(off.dispatch({ type: 'setWalls', add: [{ a: [2, 0], b: [2, 5], kind: 'wall' }] }));
    done(off.dispatch({ type: 'useAction', actor: 'w', action: 'T:射#shoot', targets: ['g'] }));
    expect(lastRoll(off).vs).toBe(15);
  });

  it('敏捷豁免：从范围原点算；墙后面的不受影响，半身掩护豁免 +2；圣火术不给掩护', () => {
    const s = setup([shooter(), goblin('g', {}, 30), goblin('h', {}, 30)], { w: [0, 0], g: [4, 0], h: [4, 3] });
    done(s.dispatch({ type: 'setWalls', add: [{ a: [2, -5], b: [2, 1], kind: 'wall' }, { a: [2, 2.6], b: [2, 6], kind: 'wall' }] }));
    done(s.dispatch({ type: 'useAction', actor: 'w', action: 'T:爆#cast', targets: ['g', 'h'], area: { cells: ['4,0', '4,3'], origin: { x: 0.5, y: 2 } } }));
    const notes = evs(s, 'note').map((n) => String(n.text));
    expect(notes.some((t) => t.includes('全身掩护') && t.includes('地精g'))).toBe(false);
    const saves = evs(s, 'd20Rolled').filter((r) => r.kind === 'save');
    expect(saves.map((r) => r.roller).sort()).toEqual(['g', 'h']);
    // h 在下面那段墙后面露出一半：半身掩护
    expect(saves.find((r) => r.roller === 'h').mods.map((m: { label: string }) => m.label)).toContain('半身掩护');
    // 整道墙挡住：不受影响
    const t = setup([shooter(), goblin('g', {}, 30)], { w: [0, 0], g: [4, 0] });
    done(t.dispatch({ type: 'setWalls', add: [{ a: [2, -5], b: [2, 5], kind: 'wall' }] }));
    done(t.dispatch({ type: 'useAction', actor: 'w', action: 'T:爆#cast', targets: ['g'], area: { cells: ['4,0'], origin: { x: 0.5, y: 0.5 } } }));
    expect(evs(t, 'note').some((n) => String(n.text).includes('全身掩护'))).toBe(true);
    expect(evs(t, 'd20Rolled').filter((r) => r.kind === 'save')).toHaveLength(0);
    // 圣火术：半身掩护也不加
    const u = setup([shooter(), goblin('g', {}, 30)], { w: [0, 0], g: [4, 0] });
    done(u.dispatch({ type: 'setWalls', add: [{ a: [2, 0], b: [2, 5], kind: 'wall' }] }));
    done(u.dispatch({ type: 'useAction', actor: 'w', action: 'T:圣#cast', targets: ['g'] }));
    expect(lastRoll(u).mods.map((m: { label: string }) => m.label)).not.toContain('半身掩护');
  });
});
