// 重放最后一步（Session.redoLast）：骰面和回答照旧，关掉的可选能力重新问；这次用了能力，从那里往后的骰子重新掷
import { describe, expect, it } from 'vitest';
import { Session, type Entry } from '../../src/combat';
import { done, evs, fighter, goblin, last, pending, setup } from './helpers';

/** 测试用的「幸运」：掷完 d20 可以花一点重骰（和以前窗口里的英雄激励一个写法） */
const LUCK_KEY = 'TEST:幸运';
const LUCK = 'TEST:幸运#reroll';
const luckEntry: Entry = {
  triggers: [{ id: 'reroll', label: '幸运：重骰', on: 'd20Rolled', role: 'actor', window: 'before', optional: true, cost: [{ resource: '幸运' }], modify: [{ op: 'reroll', die: 'd20', keep: 'new' }] }],
};

function scene() {
  const f = fighter();
  const x = setup([{ ...f, view: { ...f.view, resources: { 幸运: 1 }, sources: [LUCK_KEY], entries: { [LUCK_KEY]: luckEntry } } }, { ...goblin('g'), hp: 60 }]);
  // 平时关着：掷骰不问
  done(x.s.dispatch({ type: 'setTriggerOff', id: 'f', key: LUCK, off: true }));
  return x;
}
const used = (s: Session) => s.state.combatants.f.live.resourcesUsed['幸运'] ?? 0;

describe('重放最后一步', () => {
  it('关掉的幸运平时不问；重放时问，不用 = 结果一模一样、不多掷骰子', () => {
    const { s, dice } = scene();
    dice.push(15, 6);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: 'weapon:ls', targets: ['g'] }));
    const before = { roll: last(s, 'd20Rolled').total, hp: s.state.combatants.g.live.hp, n: s.transactions.length };

    const d = pending(s.redoLast('all'));
    expect(d.kind).toBe('optionalTrigger');
    expect(d.options.some((o) => o.label.includes('幸运'))).toBe(true);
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

  it('重放时用了幸运：d20 多掷一颗，后面的伤害骰也重新掷', () => {
    const { s, dice } = scene();
    dice.push(4);   // 4 + 5 = 9：没打中，不掷伤害
    done(s.dispatch({ type: 'useAction', actor: 'f', action: 'weapon:ls', targets: ['g'] }));
    const hp0 = 60;

    const d = pending(s.redoLast('all'));
    const opt = d.options.find((o) => o.label.includes('幸运'))!;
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

describe('英雄激励：事后原地重骰一颗骰子（Session.rerollDie）', () => {
  /** 地精逼战士过敏捷豁免（DC 15），失败 4d6、成功减半 */
  const blast: Entry = {
    actions: [{
      id: 'use', name: '爆炸', activation: 'action', targeting: { type: 'creature', count: 1 },
      root: [{ kind: 'save', ability: 'dex', dc: 15, onFail: [{ kind: 'damage', dice: '4d6', type: '火焰', id: 'd' }], onSuccess: [{ kind: 'damage', ref: 'd', scale: 0.5 }] }],
    }],
  };
  function blastScene() {
    const f = fighter();
    const x = setup([
      { ...f, view: { ...f.view, hpMax: 40, resources: { 英雄激励: 1 } } },
      { ...goblin('g'), view: { ...goblin('g').view, sources: ['TEST:爆炸'], entries: { 'TEST:爆炸': blast } } },
    ]);
    x.dice.push(3, 2, 3, 4, 5);   // 豁免 3（没过），伤害 2+3+4+5 = 14
    done(x.s.dispatch({ type: 'useAction', actor: 'g', action: 'TEST:爆炸#use', targets: ['f'] }));
    return x;
  }
  const hp = (s: Session) => s.state.combatants.f.live.hp;
  const tapeOf = (s: Session) => s.transactions.at(-1)!.input.tape;

  it('重骰豁免还是没过：伤害骰一颗不变，花掉英雄激励', () => {
    const { s, dice } = blastScene();
    expect(hp(s)).toBe(40 - 14);
    const n = s.transactions.length;
    done(s.rerollDie(n - 1, { tape: 0, term: 0, face: 0 }, { by: 'heroic', who: 'f', value: 6 }));
    expect(hp(s)).toBe(40 - 14);
    expect(tapeOf(s)[1].faces).toEqual([[2, 3, 4, 5]]);
    expect(s.state.combatants.f.live.resourcesUsed['英雄激励']).toBe(1);
    expect(s.transactions.length).toBe(n);
    expect(dice.left()).toBe(0);
    expect(evs(s, 'note').some((e) => String(e.text).includes('3 → 6'))).toBe(true);
  });

  it('重骰后过了：还是那组伤害骰，减半', () => {
    const { s } = blastScene();
    done(s.rerollDie(s.transactions.length - 1, { tape: 0, term: 0, face: 0 }, { by: 'heroic', who: 'f', value: 18 }));
    expect(hp(s)).toBe(40 - 7);
  });

  it('只能重骰自己掷的、最后一笔里的；没有英雄激励不行；DM 强制哪一笔都行、不花东西', () => {
    const { s } = blastScene();
    const i = s.transactions.length - 1;
    // 伤害骰是地精掷的
    expect(s.rerollDie(i, { tape: 1, term: 0, face: 0 }, { by: 'heroic', who: 'f', value: 6 }).status).toBe('rejected');
    done(s.dispatch({ type: 'heal', id: 'f', amount: 1 }));
    expect(s.rerollDie(i, { tape: 0, term: 0, face: 0 }, { by: 'heroic', who: 'f', value: 6 }).status).toBe('rejected');
    // DM 改那颗伤害骰 2 → 6：多 4 点伤害，后面那笔治疗照样重放
    done(s.rerollDie(i, { tape: 1, term: 0, face: 0 }, { by: 'dm', value: 6 }));
    expect(hp(s)).toBe(40 - 18 + 1);
    expect(s.state.combatants.f.live.resourcesUsed['英雄激励'] ?? 0).toBe(0);
  });

  it('没有英雄激励了不能用', () => {
    const { s } = blastScene();
    const i = s.transactions.length - 1;
    done(s.rerollDie(i, { tape: 0, term: 0, face: 0 }, { by: 'heroic', who: 'f', value: 6 }));
    const r = s.rerollDie(i, { tape: 0, term: 0, face: 0 }, { by: 'heroic', who: 'f', value: 7 });
    expect(r.status === 'rejected' && r.reason).toContain('没有英雄激励');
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
