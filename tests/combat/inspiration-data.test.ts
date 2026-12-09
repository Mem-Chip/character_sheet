// 给 / 花英雄激励的数据改成自动（BACKLOG 小 4）：奥法殡葬师「晓亡之理」、散塔林会暴徒「家人至上」；
// 协助动作的「稳定伤势」选项（stabilize 节点 + stabilized 窗口）
import { describe, expect, it } from 'vitest';
import rulesJson from '../../data/rules-2024.json';
import spellsJson from '../../data/dyn/spells.json';
import featuresJson from '../../data/dyn/features.json';
import booksJson from '../../data/dyn/ai/books.json';
import { RuleBook, Session, createEncounter, makeCombatant, makeView, scriptedDice, type RuleFile, type ViewInit } from '../../src/combat';
import { done, pending } from './helpers';

const FILES = [rulesJson, booksJson, spellsJson, featuresJson] as unknown as RuleFile[];
const HELP = 'XPHB:action:协助#use';

function scene(people: Array<{ id: string; view: Partial<ViewInit>; hp?: number }>) {
  const dice = scriptedDice();
  const s = new Session(createEncounter('t'), { rules: new RuleBook(FILES), diceFor: () => dice });
  for (const p of people) {
    done(s.dispatch({
      type: 'addCombatant',
      combatant: makeCombatant({ id: p.id, kind: 'pc', side: 'party', hp: p.hp, view: makeView({ name: p.id, hpMax: 20, resources: { 英雄激励: 1 }, ...p.view }) }),
    }));
  }
  return { s, dice };
}
/** 有没有英雄激励（上限 1，用掉 1 = 没有） */
const inspired = (s: Session, id: string) => (s.state.combatants[id].live.resourcesUsed['英雄激励'] ?? 0) < 1;

describe('协助：稳定伤势', () => {
  it('感知（医药）DC 10 过了：0 生命值的盟友伤势稳定；没过：不稳定', () => {
    const { s, dice } = scene([{ id: 'h', view: { skill: { 医药: 2 } } }, { id: 'd', view: {}, hp: 0 }]);
    const d = pending(s.dispatch({ type: 'useAction', actor: 'h', action: HELP, targets: ['d'] }));
    const opt = d.options.find((o) => o.label.startsWith('稳定伤势'))!;
    dice.push(5);   // 5 + 2 < 10
    done(s.decide([opt.id]));
    expect(s.state.combatants.d.live.stable).toBe(false);
    pending(s.dispatch({ type: 'useAction', actor: 'h', action: HELP, targets: ['d'] }));
    dice.push(12);
    done(s.decide([opt.id]));
    expect(s.state.combatants.d.live.stable).toBe(true);
  });
});

describe('奥法殡葬师：晓亡之理', () => {
  it('协助稳定伤势后问要不要获得英雄激励；长休一次；已经有英雄激励时不问', () => {
    const { s, dice } = scene([
      { id: 'u', view: { skill: { 医药: 2 }, sources: ['AU:奥法殡葬师'] } },
      { id: 'd1', view: {}, hp: 0 }, { id: 'd2', view: {}, hp: 0 }, { id: 'd3', view: {}, hp: 0 },
    ]);
    // 有英雄激励时：稳定了也不问
    let d = pending(s.dispatch({ type: 'useAction', actor: 'u', action: HELP, targets: ['d1'] }));
    const opt = d.options.find((o) => o.label.startsWith('稳定伤势'))!;
    dice.push(15, 1);   // d20 + 源死之识的 1d4
    done(s.decide([opt.id]));
    expect(s.state.combatants.d1.live.stable).toBe(true);
    // 花掉英雄激励，再稳定一个：问，答是 → 拿回英雄激励
    done(s.dispatch({ type: 'setUsage', id: 'u', resource: '英雄激励', used: 1 }));
    pending(s.dispatch({ type: 'useAction', actor: 'u', action: HELP, targets: ['d2'] }));
    dice.push(15, 1);   // d20 + 源死之识的 1d4
    d = pending(s.decide([opt.id]));
    expect(d.options.map((o) => o.label).join()).toContain('晓亡之理');
    let r = s.decide(d.options.length ? [d.options[0].id] : []);
    for (let i = 0; i < 3 && r.status === 'pending'; i++) r = s.decide([r.decision.options[0].id]);
    done(r);
    expect(inspired(s, 'u')).toBe(true);
    // 长休前第二次：次数用完，不再问
    done(s.dispatch({ type: 'setUsage', id: 'u', resource: '英雄激励', used: 1 }));
    pending(s.dispatch({ type: 'useAction', actor: 'u', action: HELP, targets: ['d3'] }));
    dice.push(15, 1);   // d20 + 源死之识的 1d4
    done(s.decide([opt.id]));
    expect(inspired(s, 'u')).toBe(false);
  });
});

describe('散塔林会暴徒：家人至上', () => {
  it('掷先攻时花英雄激励：自己再掷一颗取高，之后掷先攻的盟友也再掷一颗取高；先掷的盟友不补', () => {
    const { s, dice } = scene([
      { id: 'a1', view: {} },
      { id: 'z', view: { sources: ['FRHoF:散塔林会暴徒'] } },
      { id: 'a2', view: {} },
    ]);
    dice.push(5, 3, 17, 4, 12);   // a1 掷 5；z 掷 3 → 再掷 17；a2 掷 4 → 再掷 12
    const d = pending(s.dispatch({ type: 'startCombat' }));
    expect(d.options.map((o) => o.label).join()).toContain('家人至上');
    let r = s.decide([d.options[0].id]);
    for (let i = 0; i < 3 && r.status === 'pending'; i++) r = s.decide([r.decision.options[0].id]);
    done(r);
    const init = (id: string) => s.state.combatants[id].initiative;
    expect(init('a1')).toBe(5);
    expect(init('z')).toBe(17);
    expect(init('a2')).toBe(12);
    expect(inspired(s, 'z')).toBe(false);
  });

  it('没有英雄激励：不问，照常掷', () => {
    const { s, dice } = scene([{ id: 'z', view: { sources: ['FRHoF:散塔林会暴徒'] } }, { id: 'a2', view: {} }]);
    done(s.dispatch({ type: 'setUsage', id: 'z', resource: '英雄激励', used: 1 }));
    dice.push(3, 4);
    done(s.dispatch({ type: 'startCombat' }));
    expect(s.state.combatants.z.initiative).toBe(3);
    expect(s.state.combatants.a2.initiative).toBe(4);
  });
});
