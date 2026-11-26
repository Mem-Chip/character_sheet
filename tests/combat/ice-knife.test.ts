// 冰刃：攻击 + 爆开（目标和它 5 尺内的每个生物豁免，寒冷伤害掷一次共用）
import { describe, expect, it } from 'vitest';
import { RULE_FILES } from '../../src/bridge/rule-files';
import { RuleBook, Session, createEncounter, makeCombatant, makeView, scriptedDice, type Positions } from '../../src/combat';
import { done, pending } from './helpers';

function scene(withMap: boolean) {
  const dice = scriptedDice();
  const positions = { w: { x: 0, y: 0, s: 1 }, g: { x: 6, y: 0, s: 1 }, h: { x: 7, y: 0, s: 1 }, k: { x: 10, y: 0, s: 1 } } as Positions;
  const s = new Session(createEncounter('i'), { rules: new RuleBook(RULE_FILES), diceFor: () => dice, positions: () => (withMap ? positions : null) });
  done(s.dispatch({
    type: 'addCombatant',
    combatant: makeCombatant({ id: 'w', kind: 'pc', view: makeView({ name: '法师', hpMax: 20, spell: { dc: 15, atk: 7, mod: 3, ability: 'int' }, slots: { 1: 2 }, sources: ['XPHB:spell:冰刃'] }) }),
  }));
  for (const id of ['g', 'h', 'k']) {
    done(s.dispatch({ type: 'addCombatant', combatant: makeCombatant({ id, kind: 'monster', side: 'enemy', view: makeView({ name: id, score: { dex: 10 }, ac: 10, hpMax: 40 }) }) }));
  }
  return { s, dice };
}
const hp = (s: Session, id: string) => s.state.combatants[id].live.hp;

describe('冰刃', () => {
  it('有地图：命中 1d10，目标和 5 尺内的都豁免，失败吃同一次的 2d6 寒冷；10 尺外的不受影响', () => {
    const { s, dice } = scene(true);
    // 攻击 15 命中，穿刺 4；寒冷 2d6 = 3+3；g 豁免 2（失败），h 豁免 18（成功）
    dice.push(15, 4, 2, 3, 3, 18);
    done(s.dispatch({ type: 'useAction', actor: 'w', action: 'XPHB:spell:冰刃#cast', targets: ['g'], slotLevel: 1 }));
    expect(hp(s, 'g')).toBe(40 - 4 - 6);
    expect(hp(s, 'h')).toBe(40);
    expect(hp(s, 'k')).toBe(40);
  });

  it('没有地图：不会把全场都算进去，问谁在 5 尺内', () => {
    const { s, dice } = scene(false);
    dice.push(15, 4);
    const d = pending(s.dispatch({ type: 'useAction', actor: 'w', action: 'XPHB:spell:冰刃#cast', targets: ['g'], slotLevel: 1 }));
    expect(d.prompt).toContain('冰刃爆开');
  });
});
