// 升环多一道攻击的法术（targeting.count 按环阶 + repeat）：用全套规则数据（含 reviewed.json）跑咒火闪焰。
import { describe, expect, it } from 'vitest';
import { RULE_FILES } from '../../src/bridge/rule-files';
import { RuleBook, Session, createEncounter, makeCombatant, makeView, scriptedDice } from '../../src/combat';
import { done } from './helpers';

const KEY = 'FRHoF:spell:咒火闪焰';

function scene() {
  const dice = scriptedDice();
  const s = new Session(createEncounter('t'), { rules: new RuleBook(RULE_FILES), diceFor: () => dice });
  const add = (id: string, view: Record<string, unknown>) => done(s.dispatch({
    type: 'addCombatant', combatant: makeCombatant({ id, kind: id === 'w' ? 'pc' : 'monster', view: makeView({ name: id, hpMax: 60, ac: 15, ...view }) }),
  }));
  add('w', { level: 5, pb: 3, spell: { dc: 14, atk: 6, mod: 3, ability: 'cha' }, slots: { 1: 4, 2: 3, 3: 2 }, sources: [KEY] });
  add('g1', {});
  add('g2', {});
  done(s.dispatch({ type: 'startCombat', order: ['w', 'g1', 'g2'] }));
  return { s, dice, hp: (id: string) => s.state.combatants[id].live.hp };
}

describe('咒火闪焰：升环每高一环多一道', () => {
  it('1 环只有一道', () => {
    const { s } = scene();
    expect(() => done(s.dispatch({ type: 'useAction', actor: 'w', action: `${KEY}#use`, targets: ['g1', 'g1'], slotLevel: 1 }))).toThrow();
  });

  it('3 环三道：可以都打同一个目标，每道各掷攻击和伤害', () => {
    const { s, dice, hp } = scene();
    for (let i = 0; i < 3; i++) dice.push(15, 2, 3);   // 命中，2d10 = 5
    done(s.dispatch({ type: 'useAction', actor: 'w', action: `${KEY}#use`, targets: ['g1', 'g1', 'g1'], slotLevel: 3 }));
    expect(hp('g1')).toBe(60 - 15);
  });

  it('2 环两道分给两个目标', () => {
    const { s, dice, hp } = scene();
    dice.push(15, 2, 3, 15, 4, 4);
    done(s.dispatch({ type: 'useAction', actor: 'w', action: `${KEY}#use`, targets: ['g1', 'g2'], slotLevel: 2 }));
    expect(hp('g1')).toBe(60 - 5);
    expect(hp('g2')).toBe(60 - 8);
  });
});
