// 光照：一处有多亮（环境光、光源、墙挡光、区域）、黑暗视觉 / 盲视 / 魔鬼视界、魔法黑暗、引擎按光照答「能不能看见」
import { describe, expect, it } from 'vitest';
import {
  RuleBook, Session, createEncounter, lightAt, lightEnv, makeCombatant, makeView, parseSenses, scriptedDice, seesWith,
  type LightInput, type Positions, type RuleFile, type Zone,
} from '../../src/combat';
import { FILES, done, evs, goblin, wizard, type Who } from './helpers';

const box = (x: number, y: number) => ({ x, y, s: 1 });
const zone = (cells: string[], light: Zone['light']): Zone => ({
  id: 'z', name: '黑暗术', cells, source: null, entryKey: 'zone', on: [], do: [], affects: 'all', oncePerTurn: true, confirm: false, link: null, untilRound: null, hits: {}, light,
} as Zone);

describe('一处有多亮', () => {
  it('环境黑暗：火把明亮 20 尺 + 微光 20 尺，再远是黑暗；墙后面照不到', () => {
    const torch: LightInput = { ambient: 'dark', lights: [{ x: 0.5, y: 0.5, bright: 20, dim: 20 }] };
    const env = lightEnv({}, null, torch);
    expect(lightAt({ x: 4.5, y: 0.5 }, env)).toBe('bright');
    expect(lightAt({ x: 6.5, y: 0.5 }, env)).toBe('dim');
    expect(lightAt({ x: 9.5, y: 0.5 }, env)).toBe('dark');
    const walled = lightEnv({ walls: { w: { id: 'w', a: [2, -5], b: [2, 5], kind: 'wall' } } }, null, torch);
    expect(lightAt({ x: 3.5, y: 0.5 }, walled)).toBe('dark');
    expect(lightAt({ x: 1.5, y: 0.5 }, walled)).toBe('bright');
  });

  it('带在身上的光源跟着棋子走；棋子不在地图上就不亮', () => {
    const input: LightInput = { ambient: 'dark', lights: [{ on: 'w', bright: 20, dim: 20 }] };
    expect(lightAt({ x: 10.5, y: 0.5 }, lightEnv({}, { w: box(10, 0) }, input))).toBe('bright');
    expect(lightAt({ x: 10.5, y: 0.5 }, lightEnv({}, {}, input))).toBe('dark');
  });

  it('魔法黑暗盖过光源；环境明亮也照不亮它', () => {
    const env = lightEnv({ zones: { z: zone(['3,0'], 'magicDark') } }, null, { ambient: 'bright', lights: [] });
    expect(lightAt({ x: 3.5, y: 0.5 }, env)).toBe('magicDark');
    expect(lightAt({ x: 4.5, y: 0.5 }, env)).toBe('bright');
  });
});

describe('看不看得见', () => {
  const dark = lightEnv({}, null, { ambient: 'dark', lights: [] });

  it('黑暗里：没有黑暗视觉看不见，黑暗视觉够得着看得见；盲视在范围内看得见', () => {
    expect(seesWith(dark, box(0, 0), box(4, 0), undefined, 20)).toBe(false);
    expect(seesWith(dark, box(0, 0), box(4, 0), { darkvision: 60 }, 20)).toBe(true);
    expect(seesWith(dark, box(0, 0), box(14, 0), { darkvision: 60 }, 70)).toBe(false);
    expect(seesWith(dark, box(0, 0), box(1, 0), { blindsight: 10 }, 5)).toBe(true);
  });

  it('自己站在黑暗里、对方在光里：看得见（不用黑暗视觉）', () => {
    const env = lightEnv({}, null, { ambient: 'dark', lights: [{ x: 8.5, y: 0.5, bright: 10, dim: 0 }] });
    expect(seesWith(env, box(0, 0), box(8, 0), undefined, 40)).toBe(true);
  });

  it('魔法黑暗：隔着、站在里面都看不见，黑暗视觉也不行；魔鬼视界、真实视觉看得穿', () => {
    const env = lightEnv({ zones: { z: zone(['2,0', '2,1'], 'magicDark') } }, null, null);
    expect(seesWith(env, box(0, 0), box(4, 0), { darkvision: 60 }, 20)).toBe(false);
    expect(seesWith(env, box(2, 0), box(4, 0), { darkvision: 60 }, 10)).toBe(false);
    expect(seesWith(env, box(0, 0), box(4, 0), { devilsight: 120, darkvision: 120 }, 20)).toBe(true);
    expect(seesWith(env, box(0, 0), box(4, 0), { truesight: 30 }, 20)).toBe(true);
    // 不隔着的地方照常
    expect(seesWith(env, box(0, 3), box(4, 3), undefined, 20)).toBe(true);
  });

  it('数据卡上的感官文字', () => {
    expect(parseSenses(['黑暗视觉 60 尺', '盲视 10 尺'])).toEqual({ darkvision: 60, blindsight: 10 });
    expect(parseSenses(['黑暗视觉120尺（不受魔法{@variantrule 黑暗|XPHB}阻碍）'])).toEqual({ darkvision: 120, devilsight: 120 });
    expect(parseSenses(undefined)).toBeUndefined();
  });
});

const TEST: RuleFile = {
  entries: {
    'T:spell:看一眼': {
      actions: [{ id: 'cast', name: '看一眼', activation: 'action', tags: ['spell'], targeting: { type: 'creature', count: 1 },
        root: [{ kind: 'if', when: 'canSee(self, target)', then: [{ kind: 'note', text: '看得见' }], else: [{ kind: 'note', text: '看不见' }] }] }],
    },
  },
} as unknown as RuleFile;

function setup(cs: Who[], at: Record<string, [number, number]>, light: LightInput | null) {
  const dice = scriptedDice();
  const positions = { current: Object.fromEntries(Object.entries(at).map(([id, [x, y]]) => [id, { x, y, s: 1 }])) as Positions };
  const ctx = { light: light as LightInput | null };
  const s = new Session(createEncounter('t'), { rules: new RuleBook([...FILES, TEST], []), diceFor: () => dice, positions: () => positions.current, vision: () => true, light: () => ctx.light });
  for (const c of cs) done(s.dispatch({ type: 'addCombatant', combatant: makeCombatant({ id: c.id, kind: c.kind, side: c.side, hp: c.hp, view: makeView(c.view) }) }));
  done(s.dispatch({ type: 'startCombat', order: cs.map((c) => c.id) }));
  return { s, ctx };
}
const look = (s: Session) => {
  done(s.dispatch({ type: 'useAction', actor: 'w', action: 'T:spell:看一眼#cast', targets: ['g'] }));
  return evs(s, 'note').map((n) => n.text).filter((t) => String(t).startsWith('看')).at(-1);
};

describe('引擎按光照答', () => {
  it('黑暗里没有黑暗视觉看不见；带了黑暗视觉、或点了火把看得见；光照记在操作上，重放不变', () => {
    const { s, ctx } = setup([wizard({ sources: ['T:spell:看一眼'] }), goblin('g', {}, 30)], { w: [0, 0], g: [4, 0] }, { ambient: 'dark', lights: [] });
    expect(look(s)).toBe('看不见');
    ctx.light = { ambient: 'dark', lights: [{ on: 'w', bright: 20, dim: 20 }] };
    done(s.dispatch({ type: 'nextTurn' }));
    done(s.dispatch({ type: 'nextTurn' }));
    expect(look(s)).toBe('看得见');
    // 撤销再重放：两次的结果和当时一样（不读现在的光照）
    ctx.light = null;
    s.undo(1);
    const notes = evs(s, 'note').map((n) => n.text).filter((t) => String(t).startsWith('看'));
    expect(notes).toEqual(['看不见']);
    const dv = setup([wizard({ sources: ['T:spell:看一眼'], senses: { darkvision: 60 } }), goblin('g', {}, 30)], { w: [0, 0], g: [4, 0] }, { ambient: 'dark', lights: [] });
    expect(look(dv.s)).toBe('看得见');
  });

  it('魔法黑暗区域（区域带 light）：隔着看不见；DM 去掉区域的光照就看得见', () => {
    const { s } = setup([wizard({ sources: ['T:spell:看一眼'], senses: { darkvision: 60 } }), goblin('g', {}, 30)], { w: [0, 0], g: [4, 0] }, null);
    done(s.dispatch({ type: 'createZone', zone: { name: '黑暗术', cells: ['2,0'], on: [], do: [], affects: 'all', oncePerTurn: true, confirm: false, light: 'magicDark' } }));
    expect(look(s)).toBe('看不见');
    const id = Object.keys(s.state.zones!)[0];
    done(s.dispatch({ type: 'editZone', id, patch: { light: null } }));
    expect(s.state.zones![id].light).toBeUndefined();
    done(s.dispatch({ type: 'nextTurn' }));
    done(s.dispatch({ type: 'nextTurn' }));
    expect(look(s)).toBe('看得见');
  });
});
