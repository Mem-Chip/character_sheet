// 徒手打击：规则书里的通用动作（core.unarmedStrike），借机攻击可以选它；
// 没拿近战武器的人也有 5 尺触及（能徒手打），敌人从身边走开照样会问借机攻击
import { describe, expect, it } from 'vitest';
import { unarmedRef, type Positions } from '../../src/combat';
import { LONGSWORD, SHORTBOW, done, evs, fighter, goblin, pending, setup, wizard } from './helpers';

/** 站位：玩家 p（1,0）｜地精 g（2,0）；轮到地精，它往右走一格 = 离开 p 的触及 */
function scene(pc: ReturnType<typeof fighter>) {
  const positions = { current: { [pc.id]: { x: 1, y: 0, s: 1 }, g: { x: 2, y: 0, s: 1 } } as Positions };
  const { s, dice } = setup([pc, goblin('g', {}, 20)], { positions });
  done(s.dispatch({ type: 'startCombat', order: ['g', pc.id] }));
  const walk = () => s.dispatch({ type: 'move', id: 'g', ft: 5, path: [{ x: 2, y: 0 }, { x: 3, y: 0 }] });
  return { s, dice, walk };
}

describe('徒手打击与借机攻击', () => {
  it('空手的法师：敌人走开也会问借机攻击，只有徒手打击可选，命中 1 + 力量 钝击', () => {
    const w = wizard({ score: { str: 14, int: 16 }, pb: 2 });
    const { s, dice, walk } = scene(w);
    const d = pending(walk());
    expect(d.to).toBe('w');
    expect(d.options.map((o) => o.label).join()).toContain('借机攻击');
    dice.push(15);           // 命中骰
    let r = s.decide([d.options[0].id]);
    // 只有一个选项（徒手打击）时不问用哪件
    for (let i = 0; i < 5 && r.status === 'pending'; i++) r = s.decide([]);
    done(r);
    const hit = evs(s, 'attackHit').at(-1);
    expect(hit, '应该打了一次').toBeTruthy();
    const dmg = evs(s, 'damageApplied').at(-1);
    expect(JSON.stringify(dmg)).toContain('钝击');
    expect(s.state.combatants.g.live.hp, '1 + 力量 2 = 3 点').toBe(17);
  });

  it('拿着武器的战士：借机攻击时武器和徒手打击都能选', () => {
    const { s, dice, walk } = scene(fighter());
    dice.push(15);
    const d = pending(walk());
    let r = s.decide([d.options[0].id]);
    const pick = pending(r);
    const labels = pick.options.map((o) => o.label);
    expect(labels).toContain('长剑');
    expect(labels).toContain('徒手打击');
    expect(labels, '远程武器不能借机攻击').not.toContain(SHORTBOW.name);
    done(s.decide([pick.options.find((o) => o.label === '徒手打击')!.id]));
    expect(evs(s, 'attackHit').at(-1)?.label).toBe('徒手打击');
    expect(s.state.combatants.g.live.hp, '1 + 力量 3 = 4 点').toBe(16);
  });

  it('背包里的长剑（held: false）来不及拔：借机攻击只能徒手，不问用哪件', () => {
    const { s, dice, walk } = scene(fighter({ attacks: [{ ...LONGSWORD, held: false }] }));
    dice.push(15);
    const d = pending(walk());
    let r = s.decide([d.options[0].id]);
    for (let i = 0; i < 5 && r.status === 'pending'; i++) r = s.decide([]);
    done(r);
    expect(evs(s, 'attackHit').at(-1)?.label).toBe('徒手打击');
  });

  it('武僧：徒手打击用自己「武艺」那条（武艺骰），不用通用的', () => {
    const monk = fighter({ name: '武僧', attacks: [], sources: ['XPHB:武僧:武艺:1'], classTable: { 武艺: '1d6' } }, 'm');
    const { s } = setup([monk]);
    expect(s.peek((tx) => unarmedRef(tx, 'm'))).toMatch(/^XPHB:武僧:武艺:1#/);
    const { s: s2 } = setup([fighter()]);
    expect(s2.peek((tx) => unarmedRef(tx, 'f'))).toBe('XPHB:action:徒手打击#use');
  });

  it('通用动作里有徒手打击，占一次攻击', () => {
    const { s, dice } = setup([fighter(), goblin('g', {}, 20)]);
    dice.push(15);
    done(s.dispatch({ type: 'startCombat', order: ['f', 'g'] }));
    const r = s.dispatch({ type: 'useAction', actor: 'f', action: 'XPHB:action:徒手打击#use', targets: ['g'] });
    done(r);
    expect(s.state.combatants.f.economy.attacksLeft, '用掉攻击动作里的一次').toBe(0);
  });
});
