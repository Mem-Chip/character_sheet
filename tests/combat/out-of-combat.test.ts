// 场景里的人可以不在战斗里：开战时选人、战斗外随便行动、移出战斗、和战斗里的人动手就自动加入、撤销
import { describe, expect, it } from 'vitest';
import { done, evs, fighter, goblin, setup } from './helpers';

function scene() {
  const { s, dice } = setup([fighter(), goblin('g', {}, 30), goblin('h', {}, 30), fighter({ name: '路人' }, 'n')]);
  // 先攻：f 15、g 10（只有这两个进战斗）
  dice.push(15, 10);
  done(s.dispatch({ type: 'startCombat', ids: ['f', 'g'] }));
  return { s, dice };
}

describe('战斗外的单位', () => {
  it('开战时只排选中的人，别的留在场景里', () => {
    const { s } = scene();
    expect(s.state.order).toEqual(['f', 'g']);
    expect(Object.keys(s.state.combatants).sort()).toEqual(['f', 'g', 'h', 'n']);
  });

  it('战斗外的人随时能行动、不花动作经济；和战斗里的同伴动手不会被拉进来', () => {
    const { s, dice } = scene();
    // 现在是 f 的回合；路人 n 在战斗外打 f 的同伴？不同阵营才算动手 —— 这里 n 打 h（两个都在战斗外）
    dice.push(10, 1);
    done(s.dispatch({ type: 'useAction', actor: 'n', action: 'weapon:ls', targets: ['h'] }));
    expect(s.state.combatants.n.economy.action).toBe(1);
    expect(s.state.order).toEqual(['f', 'g']);
  });

  it('战斗外的人打了战斗里的人：动作照战斗外的算，结算完掷先攻加入', () => {
    const { s, dice } = scene();
    // h 打 f（不是 h 的回合也行；14 没打中 AC 16），然后 h 掷先攻 12 + 2 → 排在 f（17）和 g（12）中间
    dice.push(10, 12);
    done(s.dispatch({ type: 'useAction', actor: 'h', action: 'weapon:sc', targets: ['f'] }));
    expect(s.state.order).toEqual(['f', 'h', 'g']);
    expect(evs(s, 'note').some((n) => String(n.text).includes('加入战斗'))).toBe(true);
  });

  it('战斗里的人打了战斗外的人：被打的加入；撤销后回到战斗外', () => {
    const { s, dice } = scene();
    dice.push(10, 1, 5);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: 'weapon:ls', targets: ['h'] }));
    expect(s.state.order).toEqual(['f', 'g', 'h']);
    s.undo();
    expect(s.state.order).toEqual(['f', 'g']);
  });

  it('移出战斗：正在行动的先把回合交出去；只剩一个人时不让移', () => {
    const { s } = scene();
    done(s.dispatch({ type: 'leaveCombat', id: 'f' }));
    expect(s.state.order).toEqual(['g']);
    expect(s.state.order[s.state.turnIndex]).toBe('g');
    expect(s.dispatch({ type: 'leaveCombat', id: 'g' }).status).toBe('rejected');
  });

  it('战斗中加进来的：要求进先攻的进，没要求的留在战斗外', () => {
    const { s, dice } = scene();
    dice.push(11);
    done(s.dispatch({ type: 'joinInitiative', id: 'n' }));
    expect(s.state.order).toEqual(['f', 'n', 'g']);
  });
});
