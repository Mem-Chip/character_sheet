// 第 10 次团第一类 Bug 修复回归测试：门锁、门切墙掩护、寻路不穿未探索区、回合切人重置施法位限制、魔法学徒指定法术免费施放、召唤物死亡退场断专注、体型与临时属性覆写、检定备注
import { describe, expect, it } from 'vitest';
import { heldEventFloor, type DiceHold } from '../../app/lib/dicefx';
import {
  RuleBook, Session, coverBetween, createEncounter, footprint, makeCombatant, makeView, moveWalls, routeAround, scriptedDice, splitWallByOpening, stepBlocked,
  type Positions, type RuleFile, type Wall,
} from '../../src/combat';
import { FILES, autoYes, done, evs, goblin, pending, setup, wizard } from './helpers';

const TEST_COVER: RuleFile = {
  entries: {
    'T:射': {
      actions: [{
        id: 'shoot', name: '射', activation: 'action', tags: ['attack'], targeting: { type: 'creature', count: 1 },
        root: [{ kind: 'attack', bonus: '5', attack: { melee: false, ranged: true, weapon: true }, onHit: [{ kind: 'damage', dice: '1', type: '穿刺' }] }],
      }],
    },
  },
} as unknown as RuleFile;

describe('门锁、门切墙掩护与寻路限制', () => {
  it('DM 只传 locked 上锁/开锁时，不翻转门的开关状态', () => {
    const { s } = setup([wizard(), goblin()]);
    done(s.dispatch({ type: 'setWalls', add: [{ a: [1, 0], b: [1, 1], kind: 'door' }] }));
    const id = Object.keys(s.state.walls!)[0];
    expect(s.state.walls![id].open).toBeFalsy();
    expect(s.state.walls![id].locked).toBeFalsy();

    // 关着的门上锁：仍然保持关着
    done(s.dispatch({ type: 'door', id, locked: true }));
    expect(s.state.walls![id].locked).toBe(true);
    expect(s.state.walls![id].open).toBeFalsy();

    // 开锁：仍然保持关着
    done(s.dispatch({ type: 'door', id, locked: false }));
    expect(s.state.walls![id].locked).toBeFalsy();
    expect(s.state.walls![id].open).toBeFalsy();

    // 打开门后再上锁：仍然保持开着
    done(s.dispatch({ type: 'door', id }));
    expect(s.state.walls![id].open).toBe(true);
    done(s.dispatch({ type: 'door', id, locked: true }));
    expect(s.state.walls![id].open).toBe(true);
    expect(s.state.walls![id].locked).toBe(true);
  });

  it('在已有墙段上叠画门时自动切开底墙；门打开后直穿门口不给半身掩护', () => {
    const pieces = splitWallByOpening({ a: [2, 0], b: [2, 5] }, { a: [2, 2], b: [2, 3] });
    expect(pieces).toEqual([{ a: [2, 0], b: [2, 2] }, { a: [2, 3], b: [2, 5] }]);

    const dice = scriptedDice(Array(20).fill(10));
    const positions: Positions = { w: { x: 0, y: 2, s: 1 }, g: { x: 4, y: 2, s: 1 } };
    const s = new Session(createEncounter('t'), {
      rules: new RuleBook([...FILES, TEST_COVER], []),
      diceFor: () => dice,
      positions: () => positions,
      cover: () => true,
    });
    const w = wizard({ sources: ['T:射'] });
    const g = goblin('g', {}, 30);
    done(s.dispatch({ type: 'addCombatant', combatant: makeCombatant({ id: w.id, kind: w.kind, side: w.side, hp: w.hp, view: makeView(w.view) }) }));
    done(s.dispatch({ type: 'addCombatant', combatant: makeCombatant({ id: g.id, kind: g.kind, side: g.side, hp: g.hp, view: makeView(g.view) }) }));
    done(s.dispatch({ type: 'startCombat', order: ['w', 'g'] }));

    // 先画一整道竖墙 (2,0)-(2,5)，再在 (2,2)-(2,3) 叠画一扇门
    done(s.dispatch({ type: 'setWalls', add: [{ a: [2, 0], b: [2, 5], kind: 'wall' }] }));
    done(s.dispatch({ type: 'setWalls', add: [{ a: [2, 2], b: [2, 3], kind: 'door' }] }));
    const walls = Object.values(s.state.walls!);
    expect(walls.filter((x) => x.kind === 'wall')).toHaveLength(2);
    const door = walls.find((x) => x.kind === 'door')!;

    // 门关着：全身掩护打不到
    expect(s.dispatch({ type: 'useAction', actor: 'w', action: 'T:射#shoot', targets: ['g'] }).status).toBe('rejected');

    // 打开门：直穿门口应为 0 掩护（AC 不 +2）
    done(s.dispatch({ type: 'door', id: door.id, open: true }));
    expect(coverBetween(moveWalls(s.state.walls), [], positions.w, positions.g)).toBe(0);
    done(s.dispatch({ type: 'useAction', actor: 'w', action: 'T:射#shoot', targets: ['g'] }));
    expect(evs(s, 'd20Rolled').at(-1).vs).toBe(15);
  });

  it('routeAround 传入 allowed 时不借未探索格子绕路探测黑区', () => {
    const walls: Wall[] = [{ id: 'w1', a: [2, 0], b: [2, 3], kind: 'wall' }];
    // 不限制时可以从 y=-1 绕过去
    expect(routeAround(walls, { x: 0, y: 1 }, { x: 4, y: 1 })).not.toBeNull();
    // 限制只允许已探索的 x<=1 格子时，不能穿过黑区绕路
    const blocked = routeAround(walls, { x: 0, y: 1 }, { x: 4, y: 1 }, 1, '5', 20, (x) => x <= 1);
    expect(blocked).toBeNull();
  });

  it('防止量子穿墙：大型棋子不能骑墙、自由移动不能压墙、寻路不能绕出地图边界', () => {
    // 1) 大型（2×2）棋子从 (0,1) 往上走到 (0,0)，墙 (1,0)-(1,1) 恰好夹在其 (0,0)/(1,0) 两格之间 → 必须挡住
    const shortWall: Wall[] = [{ id: 'w1', a: [1, 0], b: [1, 1], kind: 'wall' }];
    expect(stepBlocked(shortWall, { x: 0, y: 1 }, { x: 0, y: 0 }, 2)).toBe(true);

    // 2) 自由移动时棋子不能把半个身子塞进墙里
    expect(stepBlocked(shortWall, { x: 0, y: 0 }, { x: 0.4, y: 0 }, 1)).toBe(true);

    // 3) 贴着地图上边（y=0）和下边（y=5）封死的墙：带地图边界 bounds 时不能绕到 y=-1 穿过去
    const borderWall: Wall[] = [{ id: 'w2', a: [2, 0], b: [2, 5], kind: 'wall' }];
    const bounds = { x0: 0, y0: 0, x1: 5, y1: 4 };
    expect(routeAround(borderWall, { x: 0, y: 2 }, { x: 4, y: 2 }, 1, '5', 20, undefined, bounds)).toBeNull();
  });

  it('Session.rollbackTo 直接回滚到指定日志条目，且受归档锁定保护', () => {
    const { s } = setup([wizard(), goblin('g', { hpMax: 30 }, 30)]);
    const baseLen = s.transactions.length;
    done(s.dispatch({ type: 'damage', id: 'g', amount: 5, damageType: '钝击' }));
    const afterHit1 = s.transactions.length;
    done(s.dispatch({ type: 'damage', id: 'g', amount: 7, damageType: '钝击' }));
    done(s.dispatch({ type: 'damage', id: 'g', amount: 8, damageType: '钝击' }));
    expect(s.state.combatants.g.live.hp).toBe(10);

    // 回滚到第一次受伤之后（撤回 2 笔）
    expect(s.rollbackTo(afterHit1)).toBe(2);
    expect(s.transactions.length).toBe(afterHit1);
    expect(s.state.combatants.g.live.hp).toBe(25);

    // 锁定到 afterHit1 后，再回滚到更早的 baseLen 不会越过锁定点
    s.lock(afterHit1);
    expect(s.rollbackTo(baseLen)).toBe(0);
    expect(s.transactions.length).toBe(afterHit1);
  });
});

describe('每回合 1 法术位与魔法学徒指定法术免费施放', () => {
  it('回合结束时清空 slotSpellCast，不再挡住敌人回合里的反应法术；setEconomy 可手动清除', () => {
    const { s, dice } = setup([
      wizard({
        sources: ['XPHB:spell:火球术', 'XPHB:spell:护盾术'],
        slots: { 1: 4, 3: 2 },
        ac: 12,
      }),
      goblin('g', { hpMax: 40 }, 40),
    ]);
    done(s.dispatch({ type: 'startCombat', order: ['w', 'g'] }));
    // 法师回合施展 3 环火球术（消耗法术位 → slotSpellCast = true）
    dice.push(1, 3, 3, 3, 3, 3, 3, 3, 3);
    done(s.dispatch({ type: 'useAction', actor: 'w', action: 'XPHB:spell:火球术#cast', targets: ['g'], slotLevel: 3 }));
    expect(s.state.combatants.w.economy.slotSpellCast).toBe(true);

    // 同一回合内手动清除限制后可以清除标记
    done(s.dispatch({ type: 'setEconomy', id: 'w', patch: { slotSpellCast: false } }));
    expect(s.state.combatants.w.economy.slotSpellCast).toBe(false);

    // 再次标记并结束法师回合 → 进入地精回合后 slotSpellCast 应自动清零，护盾术可正常弹窗询问
    done(s.dispatch({ type: 'setEconomy', id: 'w', patch: { slotSpellCast: true } }));
    done(s.dispatch({ type: 'nextTurn' }));
    expect(s.state.combatants.w.economy.slotSpellCast).toBe(false);
    dice.push(10); // 地精 +4 + 10 = 14 命中法师 AC 12，可触发护盾术
    const p = pending(s.dispatch({ type: 'useAction', actor: 'g', action: 'weapon:sc', targets: ['w'] }));
    expect(p.kind).toBe('optionalTrigger');
    expect(p.options.some((o) => o.label.includes('护盾术'))).toBe(true);
  });

  it('魔法学徒所选 1 环法术：0 法术位可施放、同回合可与法术位法术共用、只扣 freeCast 且不影响其他法术', () => {
    const { s, dice } = setup([
      wizard({
        sources: ['XPHB:魔法学徒', 'XPHB:spell:火球术', 'XPHB:spell:治愈真言', 'XPHB:spell:魔法飞弹'],
        freeSpells: [{ spell: 'XPHB:spell:治愈真言', resource: 'freeCast', label: '魔法学徒' }],
        resources: { freeCast: 1 },
        slots: { 3: 1 }, // 故意没有 1 环法术位
      }),
      goblin('g', { hpMax: 40 }, 40),
    ]);
    done(s.dispatch({ type: 'startCombat', order: ['w', 'g'] }));
    done(s.dispatch({ type: 'damage', id: 'w', amount: 10, damageType: '钝击' }));
    const hpAfterHit = s.state.combatants.w.live.hp;
    expect(hpAfterHit).toBeLessThan(s.view('w').hpMax);

    // 1) 同回合先消耗 3 环法术位施放火球术
    dice.push(1, 3, 3, 3, 3, 3, 3, 3, 3);
    done(s.dispatch({ type: 'useAction', actor: 'w', action: 'XPHB:spell:火球术#cast', targets: ['g'], slotLevel: 3 }));
    expect(s.state.combatants.w.economy.slotSpellCast).toBe(true);

    // 2) 同回合再以附赠动作免费施放魔法学徒所选的治愈真言（0 个 1 环位，且本回合已消耗法术位，仍应成功！）
    dice.push(4, 4); // 2d4 + mod
    done(s.dispatch({ type: 'useAction', actor: 'w', action: 'free:freeCast:XPHB:spell:治愈真言#cast', targets: ['w'] }));
    expect(s.state.combatants.w.live.resourcesUsed.freeCast).toBe(1);
    expect(s.state.combatants.w.live.hp).toBeGreaterThan(hpAfterHit);

    // 3) 魔法飞弹没有获得免法术位条目，且 freeCast 用完后不能再免费施放治愈真言
    expect(s.view('w').sources.some((k) => k.includes('free:freeCast:XPHB:spell:魔法飞弹'))).toBe(false);
    done(s.dispatch({ type: 'setEconomy', id: 'w', patch: { bonus: 1 } }));
    const again = s.dispatch({ type: 'useAction', actor: 'w', action: 'free:freeCast:XPHB:spell:治愈真言#cast', targets: ['w'] });
    expect(again.status).toBe('rejected');
  });
});

describe('召唤物死亡退场断专注、体型、临时属性覆写与检定备注', () => {
  it('召唤物死亡后自动离开遭遇并结束施法者的关联专注', () => {
    const { s } = setup([
      wizard({
        level: 5,
        levels: { 德鲁伊: 5 },
        sources: ['XPHB:spell:野兽召唤术'],
        slots: { 2: 2 },
      }),
      goblin('g', {}, 20),
    ]);
    autoYes(s);
    const p = pending(s.dispatch({ type: 'useAction', actor: 'w', action: 'XPHB:spell:野兽召唤术#cast', slotLevel: 2 }));
    done(s.decide([p.options[1].id]));
    const summonId = Object.keys(s.state.combatants).find((id) => s.state.combatants[id].summoner === 'w')!;
    expect(summonId).toBeDefined();
    expect(Object.values(s.state.effects).some((e) => e.bearer === 'w' && e.key === 'concentration')).toBe(true);

    // 召唤物受到致命伤害死亡 → 自动离开遭遇且施法者专注结束
    done(s.dispatch({ type: 'damage', id: summonId, amount: 100, damageType: '挥砍' }));
    expect(s.state.combatants[summonId]).toBeUndefined();
    expect(s.state.order).not.toContain(summonId);
    expect(Object.values(s.state.effects).some((e) => e.bearer === 'w' && e.key === 'concentration')).toBe(false);
  });

  it('footprint 识别各种体型写法；setSize 改体型且可撤销', () => {
    expect(footprint('大型')).toBe(2);
    expect(footprint('L')).toBe(2);
    expect(footprint('巨型')).toBe(3);
    expect(footprint('H')).toBe(3);
    expect(footprint('超巨型')).toBe(4);
    expect(footprint('G')).toBe(4);
    expect(footprint('超巨型（4×4）')).toBe(4);

    const { s } = setup([wizard(), goblin()]);
    expect(s.view('g').size).toBe('中型');
    done(s.dispatch({ type: 'setSize', id: 'g', size: '超巨型' }));
    expect(s.view('g').size).toBe('超巨型');
    s.undo(1);
    expect(s.view('g').size).toBe('中型');
  });

  it('abilityScore 静态修正可临时覆写/加减属性值并联动豁免与技能，移除后恢复', () => {
    const { s } = setup([
      wizard({
        score: { str: 8, dex: 14, con: 12, int: 18, wis: 12, cha: 10 },
        skill: { 运动: 1 }, // 力量 -1 + 熟练 2 = 1
      }),
      goblin(),
    ]);
    expect(s.view('w').score.str).toBe(8);
    expect(s.view('w').mod.str).toBe(-1);
    expect(s.view('w').save.str).toBe(-1);
    expect(s.view('w').skill['运动']).toBe(1);

    done(s.dispatch({
      type: 'applyEffect', to: 'w', name: '调整：力量 = 19',
      inline: { name: '调整：力量 = 19', duration: { manual: true }, statics: [{ kind: 'abilityScore', ability: 'str', set: 19 }] },
    }));
    expect(s.view('w').score.str).toBe(19);
    expect(s.view('w').mod.str).toBe(4);
    expect(s.view('w').save.str).toBe(4);
    expect(s.view('w').skill['运动']).toBe(6);

    const effId = Object.keys(s.state.effects)[0];
    done(s.dispatch({ type: 'removeEffect', id: effId }));
    expect(s.view('w').score.str).toBe(8);
    expect(s.view('w').mod.str).toBe(-1);
    expect(s.view('w').skill['运动']).toBe(1);
  });

  it('groupRoll 附带 note 时写入掷骰标签', () => {
    const { s, dice } = setup([wizard(), goblin()]);
    dice.push(14);
    done(s.dispatch({ type: 'groupRoll', kind: 'check', ids: ['w'], ability: 'wis', skill: '察觉', note: '听门后动静' }));
    expect(evs(s, 'd20Rolled').at(-1).label).toContain('听门后动静');
  });
});

describe('增量同步与视图缓存稳定性', () => {
  it('Session.view 在同一状态下复用缓存，状态变化（效应/体型/撤销）后立刻失效并返回最新数值', () => {
    const { s } = setup([wizard(), goblin()]);
    const v1 = s.view('w');
    const v2 = s.view('w');
    expect(v2).toBe(v1);

    done(s.dispatch({
      type: 'applyEffect', to: 'w', name: '调整：AC +2',
      inline: { name: '调整：AC +2', duration: { manual: true }, statics: [{ kind: 'ac', bonus: 2 }] },
    }));
    const v3 = s.view('w');
    expect(v3).not.toBe(v1);
    expect(v3.ac).toBe(v1.ac + 2);
    expect(s.view('w')).toBe(v3);

    s.undo(1);
    const v4 = s.view('w');
    expect(v4.ac).toBe(v1.ac);
  });

  it('Session.applyDelta 增量补跑新事务与 pending，最终状态与 Session.restore 全量重放完全一致', () => {
    const dice = scriptedDice(Array(20).fill(12));
    const server = new Session(createEncounter('delta-test'), {
      rules: new RuleBook([...FILES, TEST_COVER], []),
      diceFor: () => dice,
    });
    const w = wizard({ sources: ['T:射'] });
    const g = goblin('g', {}, 30);
    done(server.dispatch({ type: 'addCombatant', combatant: makeCombatant({ id: w.id, kind: w.kind, side: w.side, hp: w.hp, view: makeView(w.view) }) }));
    done(server.dispatch({ type: 'addCombatant', combatant: makeCombatant({ id: g.id, kind: g.kind, side: g.side, hp: g.hp, view: makeView(g.view) }) }));
    // 先同步初始状态到镜像客户端
    const client = Session.restore(server.save(), server.ctx);
    expect(client.transactions.length).toBe(server.transactions.length);

    // 1. 服务端连续执行两笔普通事务，客户端增量应用
    const from1 = server.transactions.length;
    done(server.dispatch({ type: 'damage', id: 'g', amount: 4, damageType: '钝击' }));
    done(server.dispatch({ type: 'setSize', id: 'g', size: '大型' }));
    const ok1 = client.applyDelta({
      fromTx: from1,
      append: server.transactions.slice(from1).map((t) => t.input),
      pending: null,
      locked: server.locked,
    });
    expect(ok1).toBe(true);
    expect(client.state.combatants.g.live.hp).toBe(server.state.combatants.g.live.hp);
    expect(client.view('g').size).toBe('大型');

    // 2. 服务端进入 pending（确认掷骰/物理骰），客户端增量同步 pending，再决定完成
    const confirmServer = new Session(server.save().base, {
      rules: server.ctx.rules,
      diceFor: () => ({ id: 'confirm', roll: () => null }),
    });
    confirmServer.syncFrom(server.save());
    const confirmClient = Session.restore(confirmServer.save(), confirmServer.ctx);
    const from2 = confirmServer.transactions.length;
    const pRes = confirmServer.dispatch({ type: 'useAction', actor: 'w', action: 'T:射#shoot', targets: ['g'] });
    expect(pRes.status).toBe('pending');
    expect(confirmClient.applyDelta({
      fromTx: from2,
      append: [],
      pending: confirmServer.pending!.input,
    })).toBe(true);
    expect(confirmClient.pending?.decision.id).toBe(confirmServer.pending?.decision.id);

    // 完成决定后增量同步
    let step = confirmServer.decide('roll');
    while (step.status === 'pending') step = confirmServer.decide('roll');
    expect(step.status).toBe('done');
    expect(confirmClient.applyDelta({
      fromTx: from2,
      append: confirmServer.transactions.slice(from2).map((t) => t.input),
      pending: null,
    })).toBe(true);
    expect(confirmClient.pending).toBeNull();
    expect(confirmClient.state).toEqual(confirmServer.state);

    // 3. fromTx 不连续时返回 false（通知调用方回退全量拉取）
    expect(confirmClient.applyDelta({ fromTx: 999, append: [], pending: null })).toBe(false);
  });

  it('Session.syncFrom 前缀一致走增量、历史改写（undo/override）自动回退全量重放', () => {
    const { s } = setup([wizard(), goblin('g', {}, 30)]);
    const mirror = Session.restore(s.save(), s.ctx);

    // 无变化：走增量（0 重放）
    expect(mirror.syncFrom(s.save())).toBe('incremental');

    // 新增事务：走增量
    done(s.dispatch({ type: 'damage', id: 'g', amount: 5, damageType: '挥砍' }));
    done(s.dispatch({ type: 'damage', id: 'g', amount: 3, damageType: '穿刺' }));
    expect(mirror.syncFrom(s.save())).toBe('incremental');
    expect(mirror.state.combatants.g.live.hp).toBe(22);

    // 撤销一笔：前缀变化，自动回退全量重放
    s.undo(1);
    expect(mirror.syncFrom(s.save())).toBe('full');
    expect(mirror.state.combatants.g.live.hp).toBe(25);
    expect(mirror.transactions.length).toBe(s.transactions.length);

    // 另一场遭遇（不同 base）：返回 base-mismatch
    const other = new Session(createEncounter('other-enc'), s.ctx);
    expect(mirror.syncFrom(other.save())).toBe('base-mismatch');
  });

  it('heldEventFloor 按事件水位线精确控制分段日志放行与压住范围', () => {
    const idle: DiceHold = { tx: null, txEv: new Map(), chat: new Set() };
    expect(heldEventFloor(idle, 0)).toBeNull();
    expect(heldEventFloor(idle, 5)).toBeNull();

    // 第 5 笔事务里：第 1 次掷骰（ev=1）已停稳，第 2 次伤害骰（ev=4）还在滚
    const rollingDmg: DiceHold = { tx: 5, txEv: new Map([[5, 4]]), chat: new Set() };
    expect(heldEventFloor(rollingDmg, 4)).toBeNull(); // 更早的事务不受影响
    expect(heldEventFloor(rollingDmg, 5)).toBe(4);    // 第 5 笔：0..3（命中结果）立刻显示，4 及之后显示「掷骰中…」
    expect(heldEventFloor(rollingDmg, 6)).toBe(0);    // 之后的事务先整笔压住避免乱序
  });
});
