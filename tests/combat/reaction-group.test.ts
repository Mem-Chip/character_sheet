// 「要使用以下能力吗」里，同一个人都要花反应的几项标成一组（界面按单选画）；不花反应的不进组，照旧可以一起勾
import { describe, expect, it } from 'vitest';
import rulesJson from '../../data/rules-2024.json';
import {
  RuleBook, Session, createEncounter, makeCombatant, makeView, scriptedDice, type Positions, type RuleFile,
} from '../../src/combat';
import { done, evs } from './helpers';

const trig = (id: string, cost: unknown[]) => ({
  id, label: id, on: 'leftReach', window: 'after', role: 'target', optional: true, cost, do: [{ kind: 'note', text: `用了${id}` }],
});
const TEST = {
  note: 'T',
  entries: {
    'T:反应甲': { name: '反应甲', triggers: [trig('反应甲', [{ economy: 'reaction' }])] },
    'T:反应乙': { name: '反应乙', triggers: [trig('反应乙', [{ economy: 'reaction' }])] },
    'T:顺手': { name: '顺手', triggers: [trig('顺手', [])] },
  },
} as unknown as RuleFile;

function scene() {
  const dice = scriptedDice();
  const positions = { current: { f: { x: 0, y: 0, s: 1 }, g: { x: 1, y: 0, s: 1 } } as Positions };
  const s = new Session(createEncounter('c'), { rules: new RuleBook([rulesJson as unknown as RuleFile, TEST]), diceFor: () => dice, positions: () => positions.current });
  const add = (id: string, view: Record<string, unknown>, kind: 'pc' | 'monster' = 'pc') => done(s.dispatch({
    type: 'addCombatant',
    combatant: makeCombatant({ id, kind, ...(kind === 'monster' ? { side: 'enemy' } : {}), view: makeView({ name: id, hpMax: 30, ac: 12, ...view }) }),
  }));
  // 手里有近战武器才有触及范围（leftReach 才会开窗口）
  add('f', { score: { str: 16 }, sources: ['T:反应甲', 'T:反应乙', 'T:顺手'], attacks: [{ id: 'ls', name: '长剑', bonus: 5, damage: '1d8 + 3', damageType: '挥砍', melee: true, ranged: false, finesse: false, ability: 'str' }] });
  add('g', {}, 'monster');
  done(s.dispatch({ type: 'startCombat', order: ['g', 'f'] }));
  return s;
}

describe('可选触发：同一个人花反应的几项是一组', () => {
  it('两项反应同组，不花反应的那项不进组；两项反应都勾也只用得了第一项', () => {
    const s = scene();
    let r = s.dispatch({ type: 'move', id: 'g', ft: 10, path: [{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }] });
    // 前面可能先问别的（借机攻击是动作，另一个决定）：一路拒绝，直到问到我们这几项
    for (let i = 0; i < 5 && r.status === 'pending' && !r.decision.options.some((o) => o.label.includes('反应甲')); i++) r = s.decide([]);
    if (r.status !== 'pending') throw new Error('没有问到可选触发');
    const opt = (name: string) => r.status === 'pending' ? r.decision.options.find((o) => o.label.includes(name))! : null!;
    expect(r.decision.kind).toBe('optionalTrigger');
    // 决定带着「因为哪件事问的」：界面的上下文预览只列这一串因果的事件
    expect(typeof r.decision.context).toBe('number');
    expect(opt('反应甲').group).toBe('f:reaction');
    expect(opt('反应乙').group).toBe('f:reaction');
    expect(opt('顺手').group).toBeUndefined();
    r = s.decide([opt('反应甲').id, opt('反应乙').id, opt('顺手').id]);
    for (let i = 0; i < 5 && r.status === 'pending'; i++) r = s.decide([]);
    done(r);
    const used = evs(s, 'note').map((e) => e.text as string).filter((t) => t.startsWith('用了'));
    expect(used.sort()).toEqual(['用了反应甲', '用了顺手'].sort());
    expect(s.state.combatants.f.economy.reaction).toBe(0);
  });
});
