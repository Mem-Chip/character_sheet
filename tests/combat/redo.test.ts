// 重放最后一步（Session.redoLast）：骰面和回答照旧，关掉的可选能力重新问；这次用了能力，从那里往后的骰子重新掷
import { describe, expect, it } from 'vitest';
import { Session } from '../../src/combat';
import { done, evs, fighter, goblin, last, pending, setup } from './helpers';

const INSPIRE = 'XPHB:rule:英雄激励#reroll';
const INSPIRE_DMG = 'XPHB:rule:英雄激励#rerollDamage';

function scene() {
  const f = fighter();
  const x = setup([{ ...f, view: { ...f.view, resources: { 英雄激励: 1 } } }, { ...goblin('g'), hp: 60 }]);
  // 平时关着：掷骰不问
  done(x.s.dispatch({ type: 'setTriggerOff', id: 'f', key: INSPIRE, off: true }));
  done(x.s.dispatch({ type: 'setTriggerOff', id: 'f', key: INSPIRE_DMG, off: true }));
  return x;
}
const used = (s: Session) => s.state.combatants.f.live.resourcesUsed['英雄激励'] ?? 0;

describe('重放最后一步', () => {
  it('关掉的英雄激励平时不问；重放时问，不用 = 结果一模一样、不多掷骰子', () => {
    const { s, dice } = scene();
    dice.push(15, 6);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: 'weapon:ls', targets: ['g'] }));
    const before = { roll: last(s, 'd20Rolled').total, hp: s.state.combatants.g.live.hp, n: s.transactions.length };

    const d = pending(s.redoLast('all'));
    expect(d.kind).toBe('optionalTrigger');
    expect(d.options.some((o) => o.label.includes('英雄激励'))).toBe(true);
    let r = s.decide([]);
    for (let i = 0; i < 5 && r.status === 'pending'; i++) r = s.decide([]);
    done(r);
    expect(last(s, 'd20Rolled').total).toBe(before.roll);
    expect(s.state.combatants.g.live.hp).toBe(before.hp);
    expect(s.transactions.length).toBe(before.n);
    expect(used(s)).toBe(0);
    expect(dice.left()).toBe(0);
    expect(evs(s, 'note').some((e) => String(e.text).includes('重问'))).toBe(true);
  });

  it('重放时用了英雄激励：d20 重骰，后面的伤害骰也重新掷', () => {
    const { s, dice } = scene();
    dice.push(4);   // 4 + 5 = 9：没打中，不掷伤害
    done(s.dispatch({ type: 'useAction', actor: 'f', action: 'weapon:ls', targets: ['g'] }));
    const hp0 = 60;

    const d = pending(s.redoLast('all'));
    const opt = d.options.find((o) => o.label.includes('英雄激励'))!;
    dice.push(18, 2);  // 重骰 18（命中），伤害骰 2
    let r = s.decide([opt.id]);
    for (let i = 0; i < 5 && r.status === 'pending'; i++) r = s.decide([]);
    done(r);
    expect(last(s, 'd20Rolled').total).toBe(23);
    expect(s.state.combatants.g.live.hp).toBe(hp0 - 5);
    expect(used(s)).toBe(1);
    expect(dice.left()).toBe(0);

    // 存档再读回来（战役遭遇的浏览器就是这么画的）：结果一样，不会多问、少问
    const again = Session.restore(s.save(), s.ctx);
    expect(again.pending).toBeNull();
    expect(again.state.combatants.g.live.hp).toBe(hp0 - 5);
    // 之后撤销别的步骤（整场重跑）也一样
    done(s.dispatch({ type: 'heal', id: 'g', amount: 1 }));
    s.undo();
    expect(s.state.combatants.g.live.hp).toBe(hp0 - 5);
    expect(used(s)).toBe(1);
  });

  it('重放到一半放弃：那一步恢复原样', () => {
    const { s, dice } = scene();
    dice.push(15, 6);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: 'weapon:ls', targets: ['g'] }));
    const hp = s.state.combatants.g.live.hp, n = s.transactions.length;
    pending(s.redoLast('all'));
    s.cancelPending();
    expect(s.pending).toBeNull();
    expect(s.transactions.length).toBe(n);
    expect(s.state.combatants.g.live.hp).toBe(hp);
    expect(dice.left()).toBe(0);
  });

  it('只重新问指定控制者的：别人按的重放不会把我关掉的能力翻出来', () => {
    const { s, dice } = scene();
    dice.push(15, 6);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: 'weapon:ls', targets: ['g'] }));
    const hp = s.state.combatants.g.live.hp;
    done(s.redoLast(['别人']));
    expect(s.state.combatants.g.live.hp).toBe(hp);
    expect(dice.left()).toBe(0);
  });
});

describe('手动调力竭等级', () => {
  it('加到几级、减一级、减到 0 去掉；6 级照样死', () => {
    const { s } = setup([fighter()]);
    done(s.dispatch({ type: 'applyEffect', to: 'f', template: 'XPHB:condition:力竭' }));
    const eff = () => Object.values(s.state.effects).find((e) => e.bearer === 'f' && e.name === '力竭');
    done(s.dispatch({ type: 'setEffectLevel', id: eff()!.id, level: 3 }));
    expect(eff()!.state.level).toBe(3);
    expect(s.view('f').speed).toBe(30 - 15);
    done(s.dispatch({ type: 'setEffectLevel', id: eff()!.id, level: 0 }));
    expect(eff()).toBeUndefined();
    done(s.dispatch({ type: 'applyEffect', to: 'f', template: 'XPHB:condition:力竭' }));
    done(s.dispatch({ type: 'setEffectLevel', id: eff()!.id, level: 6 }));
    expect(s.state.combatants.f.live.dead).toBe(true);
  });
});

describe('英雄激励：伤害骰也能重骰', () => {
  it('命中后掷伤害时问；用了 = 重骰最小的那颗、花掉英雄激励，一次攻击只问一次', () => {
    const f = fighter();
    const { s, dice } = setup([{ ...f, view: { ...f.view, resources: { 英雄激励: 1 } } }, { ...goblin('g'), hp: 60 }]);
    done(s.dispatch({ type: 'setTriggerOff', id: 'f', key: INSPIRE, off: true }));
    dice.push(15, 1);   // 命中，伤害骰 1
    const d = pending(s.dispatch({ type: 'useAction', actor: 'f', action: 'weapon:ls', targets: ['g'] }));
    const opt = d.options.find((o) => o.label.includes('伤害骰'))!;
    expect(opt).toBeTruthy();
    dice.push(8);       // 重骰成 8
    done(s.decide([opt.id]));
    expect(s.state.combatants.g.live.hp).toBe(60 - (8 + 3));
    expect(s.state.combatants.f.live.resourcesUsed['英雄激励']).toBe(1);
  });
});

describe('restore 节点：给别人恢复资源', () => {
  it('恢复 1 次英雄激励，满了不会超', () => {
    const f = fighter();
    const { s } = setup([{ ...f, view: { ...f.view, resources: { 英雄激励: 1 } } }, { ...goblin('g'), hp: 60 }]);
    done(s.dispatch({ type: 'setUsage', id: 'f', resource: '英雄激励', used: 1 }));
    expect(s.state.combatants.f.live.resourcesUsed['英雄激励']).toBe(1);
    done(s.dispatch({ type: 'applyEffect', to: 'f', name: '鼓舞', inline: { onApply: [{ kind: 'restore', resource: '英雄激励', to: 'self' }] } }));
    expect(s.state.combatants.f.live.resourcesUsed['英雄激励']).toBe(0);
    done(s.dispatch({ type: 'applyEffect', to: 'f', name: '再鼓舞', inline: { onApply: [{ kind: 'restore', resource: '英雄激励', to: 'self' }] } }));
    expect(s.state.combatants.f.live.resourcesUsed['英雄激励']).toBe(0);
    expect(evs(s, 'note').some((e) => String(e.text).includes('已经是满的'))).toBe(true);
  });
});
