// 状态对移动的限制：恐慌不能往恐惧源靠近；擒抱者移动时拖着被擒的人（花双倍移动）
import { describe, expect, it } from 'vitest';
import { RULE_FILES } from '../../src/bridge/rule-files';
import { RuleBook, Session, createEncounter, makeCombatant, makeView, scriptedDice, type Positions } from '../../src/combat';
import { done, evs } from './helpers';

function scene(g: { x: number; y: number }) {
  const dice = scriptedDice();
  const positions = { current: { w: { x: 0, y: 0, s: 1 }, g: { ...g, s: 1 } } as Positions };
  const s = new Session(createEncounter('m'), { rules: new RuleBook(RULE_FILES), diceFor: () => dice, positions: () => positions.current });
  done(s.dispatch({ type: 'addCombatant', combatant: makeCombatant({ id: 'w', kind: 'pc', view: makeView({ name: '战士', hpMax: 30, speed: 30 }) }) }));
  done(s.dispatch({ type: 'addCombatant', combatant: makeCombatant({ id: 'g', kind: 'monster', side: 'enemy', view: makeView({ name: '地精', hpMax: 30, speed: 30 }) }) }));
  done(s.dispatch({ type: 'startCombat', order: ['w', 'g'] }));
  const sync = () => { for (const m of evs(s, 'moved')) positions.current[m.id] = { ...positions.current[m.id], ...m.to }; };
  return { s, positions, sync };
}

describe('恐慌：不能自愿往恐惧源靠近', () => {
  it('往恐惧源走被拦下，往外走可以', () => {
    const { s } = scene({ x: 5, y: 0 });
    done(s.dispatch({ type: 'applyEffect', to: 'g', source: 'w', template: 'XPHB:condition:恐慌' }));
    done(s.dispatch({ type: 'nextTurn' }));
    const r = s.dispatch({ type: 'move', id: 'g', ft: 5, path: [{ x: 5, y: 0 }, { x: 4, y: 0 }] });
    expect(r.status).toBe('rejected');
    expect(r.status === 'rejected' && r.reason).toContain('靠近');
    done(s.dispatch({ type: 'move', id: 'g', ft: 5, path: [{ x: 5, y: 0 }, { x: 6, y: 0 }] }));
  });
});

describe('擒抱：擒抱者移动时拖着被擒的人', () => {
  it('被擒的人跟着平移，移动花双倍', () => {
    const { s, positions, sync } = scene({ x: 1, y: 0 });
    done(s.dispatch({ type: 'applyEffect', to: 'g', source: 'w', template: 'XPHB:condition:受擒' }));
    done(s.dispatch({ type: 'move', id: 'w', ft: 10, path: [{ x: 0, y: 0 }, { x: 0, y: 1 }, { x: 0, y: 2 }] }));
    sync();
    expect(positions.current.g).toMatchObject({ x: 1, y: 2 });
    expect(s.state.combatants.w.economy.move).toBe(30 - 20);
  });

  it('移动不够拖的：拒绝', () => {
    const { s } = scene({ x: 1, y: 0 });
    done(s.dispatch({ type: 'applyEffect', to: 'g', source: 'w', template: 'XPHB:condition:受擒' }));
    const path = [0, 1, 2, 3, 4].map((y) => ({ x: 0, y }));
    const r = s.dispatch({ type: 'move', id: 'w', ft: 20, path });
    expect(r.status).toBe('rejected');
  });
});
