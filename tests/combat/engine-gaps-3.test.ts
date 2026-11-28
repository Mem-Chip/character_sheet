// 引擎缺口第三批（datafy/engine-gaps.md 的 E / O / K / M / I / P + 换伤害骰面）：
// 不能恢复生命、三选一、治疗窗口、压制 / 转移 / 按状态移除、生命骰、二选一代价、掷表、dieSize、灵光半径表达式
import { describe, expect, it } from 'vitest';
import { effectiveView, type Entry, type Positions } from '../../src/combat';
import { done, evs, fighter, goblin, has, last, pending, setup } from './helpers';

const KEY = 'TEST:能力';
const withEntry = (entry: Entry, extra: string[] = []) => ({ sources: [KEY, ...extra], entries: { [KEY]: entry } });
const act = (id: string, root: Entry['actions'] extends Array<infer A> | undefined ? A extends { root: infer R } ? R : never : never, more: Record<string, unknown> = {}) => ({
  id, name: id, activation: 'action' as const, targeting: { type: 'creature' as const, count: 1 }, root, ...more,
});

describe('状态细节', () => {
  it('cannot: heal —— 治疗无效', () => {
    const { s } = setup([fighter({}, 'f')]);
    done(s.dispatch({ type: 'adjustHp', id: 'f', set: 10 }));
    done(s.dispatch({ type: 'applyEffect', to: 'f', inline: { name: '颤栗之触', flags: { cannot: ['heal'] } } }));
    done(s.dispatch({ type: 'heal', id: 'f', amount: 8 }));
    expect(s.state.combatants.f.live.hp).toBe(10);
  });

  it('onlyOne：动了就没有动作和附赠动作了', () => {
    const { s } = setup([fighter(), goblin()]);
    done(s.dispatch({ type: 'startCombat', order: ['f', 'g'] }));
    done(s.dispatch({ type: 'applyEffect', to: 'f', inline: { name: '心灵鞭', flags: { onlyOne: ['action', 'bonus', 'move'] } } }));
    done(s.dispatch({ type: 'move', id: 'f', ft: 5 }));
    expect(s.state.combatants.f.economy).toMatchObject({ action: 0, bonus: 0, move: 25 });
  });
});

describe('治疗 / 临时生命值窗口', () => {
  it('healIncoming：1 点重掷、再加 5；healed after 里给临时生命值', () => {
    const entry: Entry = {
      actions: [act('cure', [{ kind: 'heal', amount: '2d8' }])],
      triggers: [{ id: 'more', on: 'healIncoming', role: 'actor', window: 'before', label: '强效治疗', modify: [{ op: 'rerollDamage', below: 1 }, { op: 'addToRoll', value: 5 }] }],
    };
    const tough: Entry = { triggers: [{ id: 't', on: 'healed', role: 'target', label: '强韧', do: [{ kind: 'tempHp', amount: 3, to: 'self' }] }] };
    const { s, dice } = setup([fighter(withEntry(entry)), { id: 'a', kind: 'pc', view: { name: '盟友', hpMax: 40, sources: ['TEST:强韧'], entries: { 'TEST:强韧': tough } } }]);
    done(s.dispatch({ type: 'adjustHp', id: 'a', set: 10 }));
    dice.push(1, 6, 4);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#cure`, targets: ['a'] }));
    expect(s.state.combatants.a.live.hp).toBe(10 + 4 + 6 + 5);
    expect(s.state.combatants.a.live.tempHp).toBe(3);
  });
});

describe('压制、转移、按状态移除', () => {
  it('suppresses：期间魅惑不算数，结束恢复', () => {
    const { s } = setup([goblin()]);
    done(s.dispatch({ type: 'applyEffect', to: 'g', template: 'XPHB:condition:魅惑' }));
    expect(has(s, 'g', '魅惑')).toBe(true);
    done(s.dispatch({ type: 'applyEffect', to: 'g', inline: { name: '安定心神', suppresses: ['魅惑'] } }));
    expect(has(s, 'g', '魅惑')).toBe(false);
    const calm = Object.values(s.state.effects).find((e) => e.name === '安定心神')!;
    done(s.dispatch({ type: 'removeEffect', id: calm.id }));
    expect(has(s, 'g', '魅惑')).toBe(true);
  });

  it('removeEffect match.implies 清掉隐含恐慌的效应', () => {
    const entry: Entry = { actions: [act('ward', [{ kind: 'removeEffect', match: { implies: '恐慌' }, from: 'self' }], { targeting: { type: 'self' } })] };
    const { s } = setup([fighter(withEntry(entry))]);
    done(s.dispatch({ type: 'applyEffect', to: 'f', inline: { name: '恐惧术', implies: ['XPHB:condition:恐慌'] } }));
    done(s.dispatch({ type: 'applyEffect', to: 'f', inline: { name: '祝福' } }));
    expect(has(s, 'f', '恐慌')).toBe(true);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#ward`, targets: [] }));
    expect(Object.values(s.state.effects).map((e) => e.name)).toEqual(['祝福']);
  });

  it('transferEffect：候选只剩一个就直接转，多个就问', () => {
    const entry: Entry = { actions: [act('move', [{ kind: 'transferEffect', match: { name: '诅咒' }, pick: { from: 'enemies', prompt: '转给谁' } }])] };
    const { s } = setup([fighter(withEntry(entry)), goblin('g'), goblin('h')]);
    done(s.dispatch({ type: 'applyEffect', to: 'g', source: 'f', inline: { name: '诅咒' } }));
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#move`, targets: ['g'] }));
    expect(Object.values(s.state.effects).find((e) => e.name === '诅咒')).toMatchObject({ bearer: 'h', source: 'f' });
  });
});

describe('代价', () => {
  it('hitDie：花一颗生命骰，掷出的数拿来治疗', () => {
    const entry: Entry = { actions: [act('rest', [{ kind: 'hitDie', to: 'self' }, { kind: 'heal', amount: 'vars.hd', to: 'self' }], { targeting: { type: 'self' } })] };
    const { s, dice } = setup([fighter({ hitDice: { 10: 2 }, ...withEntry(entry) })]);
    done(s.dispatch({ type: 'adjustHp', id: 'f', set: 5 }));
    dice.push(7);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#rest`, targets: [] }));
    expect(s.state.combatants.f.live.hp).toBe(12);
    expect(s.state.combatants.f.live.hitDiceUsed?.[10]).toBe(1);
    expect(s.peek((tx) => tx.state.combatants.f.live.hitDiceUsed)).toEqual({ 10: 1 });
  });

  it('anyOf：两种都付得起时问花哪种', () => {
    const entry: Entry = { actions: [act('meta', [{ kind: 'note', text: 'ok' }], { activation: 'free', targeting: { type: 'self' }, cost: [{ anyOf: [[{ resource: '术法点', n: 2 }], [{ slot: { min: 1 } }]] }] })] };
    const { s } = setup([fighter({ resources: { 术法点: 3 }, slots: { 1: 1 }, ...withEntry(entry) })]);
    const d = pending(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#meta`, targets: [] }));
    expect(d.options.map((o) => o.label)).toEqual(['术法点 ×2', '1 环或更高的法术位']);
    done(s.decide(['0']));
    expect(s.state.combatants.f.live.resourcesUsed.术法点).toBe(2);
    expect(s.state.combatants.f.live.slotsUsed[1] ?? 0).toBe(0);
  });
});

describe('掷表、换伤害骰面、灵光半径', () => {
  it('table 落在哪一行就执行哪一行', () => {
    const entry: Entry = {
      actions: [act('roll', [{
        kind: 'table', dice: '1d10', label: '困惑术',
        rows: [{ min: 1, text: '乱走' }, { min: 2, max: 6, text: '发呆', do: [{ kind: 'applyEffect', inline: { name: '发呆' }, to: 'target' }] }, { min: 7, max: 10, text: '乱打' }],
      }])],
    };
    const { s, dice } = setup([fighter(withEntry(entry)), goblin()]);
    dice.push(4);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#roll`, targets: ['g'] }));
    expect(last(s, 'note').text).toContain('掷出 4');
    expect(Object.values(s.state.effects).some((e) => e.name === '发呆' && e.bearer === 'g')).toBe(true);
  });

  it('dieSize：徒手 1d4 换成 1d8', () => {
    const entry: Entry = {
      actions: [act('punch', [{ kind: 'attack', bonus: 100, attack: { melee: true, unarmed: true }, onHit: [{ kind: 'damage', dice: '1d4 + 3', type: '钝击' }] }])],
      rollMods: [{ on: { kind: 'damage', attack: { unarmed: true } as never }, who: 'bearer', op: 'dieSize', value: 8, label: '武艺' }],
    };
    const { s, dice } = setup([fighter(withEntry(entry)), goblin('g', { hpMax: 30 })]);
    dice.push(15, 7);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#punch`, targets: ['g'] }));
    expect(last(s, 'damageRolled').parts[0].dice).toBe('1d8 + 3');
    expect(s.state.combatants.g.live.hp).toBe(20);
  });

  it('灵光半径写表达式（按主人的等级）', () => {
    const aura: Entry = { auras: [{ id: 'a', radius: 'cond(self.level >= 18, 30, 10)', affects: 'allies', includeSelf: false, grant: { statics: [{ kind: 'resist', values: ['火焰'] }] } }] };
    const positions = { current: { p: { x: 0, y: 0, s: 1 }, a: { x: 4, y: 0, s: 1 } } as Positions };
    const run = (level: number) => {
      const { s } = setup([
        { id: 'p', kind: 'pc', view: { name: '圣武士', level, ...withEntry(aura) } },
        { id: 'a', kind: 'pc', view: { name: '盟友', hpMax: 10 } },
      ], { positions });
      // 20 尺外：18 级的 30 尺灵光罩得到（火焰伤害减半），10 级的 10 尺罩不到
      done(s.dispatch({ type: 'damage', id: 'a', amount: 10, damageType: '火焰' }));
      return s.state.combatants.a.live.hp;
    };
    expect(run(18)).toBe(10 - 5);
    expect(run(10)).toBe(0);
  });
});

void evs;

describe('endsOn: effectEnded（随另一个效应结束）', () => {
  it('狂暴结束时，形态效应跟着结束', () => {
    const { s } = setup([fighter()]);
    done(s.dispatch({ type: 'applyEffect', to: 'f', inline: { name: '狂暴' } }));
    done(s.dispatch({ type: 'applyEffect', to: 'f', inline: { name: '熊之形态' }, duration: { endsOn: [{ event: 'effectEnded', when: "event.name == '狂暴' && event.bearer == self.id" }] } }));
    const rage = Object.values(s.state.effects).find((e) => e.name === '狂暴')!;
    done(s.dispatch({ type: 'removeEffect', id: rage.id }));
    expect(Object.values(s.state.effects).map((e) => e.name)).toEqual([]);
  });
});
