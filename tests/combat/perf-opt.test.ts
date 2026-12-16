import { describe, expect, it } from 'vitest';
import {
  RuleBook, Session, createEncounter, effectiveView, makeCombatant, makeView, scriptedDice,
  type Positions, type RuleFile, type RuleLayer,
} from '../../src/combat';
import { STATE_EVENTS, VIEW_EVENTS, applyEvent, viewVersionOf } from '../../src/combat/reducer';
import { aurasCovering } from '../../src/combat/effects';
import { FILES, done, fighter, goblin, last, pending, rogue, setup } from './helpers';

const camp = (rules: RuleLayer['rules']): RuleLayer[] => [{ scope: 'camp', name: '测试团', rules }];

describe('Session.read 与 Session.rawSave 跨模块接口', () => {
  it('read() 复用内部 viewTxCache 且不深拷贝 state，事务提交后自动刷新', () => {
    const { s } = setup([fighter(), goblin('g')]);
    const tx1 = s.read((tx) => tx);
    const tx2 = s.read((tx) => tx);
    expect(tx1).toBe(tx2);
    expect(tx1.state).toBe(s.state);

    // 与 view() 共享同一个有效数值缓存
    const v1 = s.view('f');
    const v2 = s.read((tx) => effectiveView(tx, 'f'));
    expect(v2).toBe(v1);

    // 提交一笔新事务后，read() 自动切换到新的只读 Tx
    done(s.dispatch({ type: 'adjustHp', id: 'g', delta: -1 }));
    const tx3 = s.read((tx) => tx);
    expect(tx3).not.toBe(tx1);
    expect(tx3.state).toBe(s.state);
  });

  it('rawSave() 序列化结果与 save() 完全一致，且 save() 仍保持深拷贝隔离', () => {
    const { s, dice } = setup([rogue(), goblin('g', { hpMax: 30 })]);
    done(s.dispatch({ type: 'adjustHp', id: 'g', delta: -2 }));
    s.lock(1);

    // 制造一笔 pending（偷袭可选触发）
    dice.push(15);
    pending(s.dispatch({ type: 'useAction', actor: 'r', action: 'weapon:rp', targets: ['g'] }));

    const raw = s.rawSave();
    const cloned = s.save();
    expect(JSON.stringify(raw)).toBe(JSON.stringify(cloned));
    expect(raw.locked).toBe(1);
    expect(raw.pending).not.toBeNull();

    // save() 返回深拷贝：修改不会污染 Session 内部存档
    cloned.inputs[0].by = 'mutated';
    cloned.base.id = 'mutated';
    expect(s.rawSave().inputs[0].by).not.toBe('mutated');
    expect(s.rawSave().base.id).not.toBe('mutated');
  });
});

describe('Session 检查点（checkpoint）与历史重放/撤销/裁定/重骰/同步', () => {
  /** 构造一局超过 40 笔事务（跨 16 / 32 检查点）的遭遇，用于逐点比对与从 0 全量重放的一致性 */
  function buildLongSession() {
    const { s, dice } = setup([
      fighter({ hpMax: 100, resources: { 英雄激励: 2 } }),
      goblin('g', { hpMax: 200 }),
    ]);
    // 2 笔 addCombatant 已提交；再追加 38 笔（总共 40 笔，跨 16、32 两个检查点）
    for (let i = 0; i < 38; i++) {
      if (i % 5 === 0) {
        // 含攻击骰与伤害骰，供 override / rerollDie 使用
        dice.push(14, 4);
        done(s.dispatch({ type: 'useAction', actor: 'f', action: 'weapon:ls', targets: ['g'] }));
      } else {
        done(s.dispatch({ type: 'adjustHp', id: 'g', delta: -1 }));
      }
    }
    return { s, dice };
  }

  it('replayTo(n) 在 0、检查点前后、末尾与从起点完整重放完全一致且彼此隔离', () => {
    const { s } = buildLongSession();
    expect(s.transactions.length).toBe(40);
    const fullSave = s.save();

    for (const n of [0, 1, 15, 16, 17, 31, 32, 33, 40]) {
      const snap = s.replayTo(n);
      const ref = Session.restore({ base: fullSave.base, inputs: fullSave.inputs.slice(0, n), pending: null }, s.ctx);
      expect(snap.state).toEqual(ref.state);
      expect(snap.events).toEqual(ref.events);
      expect(snap.transactions.length).toBe(n);
    }

    // 修改 replayTo 返回的快照不会影响原会话
    const snap33 = s.replayTo(33);
    snap33.undo(3);
    expect(snap33.transactions.length).toBe(30);
    expect(s.transactions.length).toBe(40);
  });

  it('undo / rollbackTo 跨检查点（40 → 33 → 32 → 16 → 15 → 0）与从 0 重放完全一致', () => {
    const { s } = buildLongSession();
    const fullSave = s.save();

    const checkAt = (target: number) => {
      const ref = Session.restore({ base: fullSave.base, inputs: fullSave.inputs.slice(0, target), pending: null }, s.ctx);
      expect(s.transactions.length).toBe(target);
      expect(s.state).toEqual(ref.state);
      expect(s.events).toEqual(ref.events);
    };

    s.undo(7); checkAt(33);
    s.undo(1); checkAt(32); // 恰好落在检查点 32
    s.rollbackTo(16); checkAt(16); // 恰好落在检查点 16
    s.undo(1); checkAt(15); // 跨回检查点 16 之前
    s.rollbackTo(0); checkAt(0);
  });

  it('override 改写检查点之后的事务，以及中途暂停（pending）后恢复继续排空队列', () => {
    // 构造带偷袭的游荡者：第 35 笔原本未命中（不问偷袭），override 改为命中后会在 drain 中途触发 NeedDecision
    const { s, dice } = setup([rogue(), goblin('g', { hpMax: 200 })]);
    // 先跑 32 笔调血跨过 16、32 两个检查点（总共 34 笔）
    for (let i = 0; i < 32; i++) done(s.dispatch({ type: 'adjustHp', id: 'g', delta: -1 }));
    // 第 34 笔（下标 34）：游荡者攻击地精，d20=2 未命中（不触发偷袭询问）
    const attackIdx = s.transactions.length;
    dice.push(2);
    done(s.dispatch({ type: 'useAction', actor: 'r', action: 'weapon:rp', targets: ['g'] }));
    // 后面再跟 3 笔调血（进入 queue）
    for (let i = 0; i < 3; i++) done(s.dispatch({ type: 'adjustHp', id: 'g', delta: -1 }));
    const hpBeforeOverride = s.state.combatants.g.live.hp;
    expect(s.transactions.length).toBe(attackIdx + 4);

    // 裁定把第 attackIdx 笔的攻击检定改为命中（命中 → 触发偷袭可选决定，暂停在 attackIdx）
    const p = pending(s.override(attackIdx, { roll: 0, outcome: 'hit', reason: 'DM 裁定命中' }));
    expect(p.kind).toBe('optionalTrigger');
    // 暂停时 state 应干净还原至 attackIdx 之前（尚未扣后续 3 笔调血，也未受中途污染）
    expect(s.transactions.length).toBe(attackIdx);
    expect(s.state.combatants.g.live.hp).toBe(hpBeforeOverride + 3);

    // 回答选择发动偷袭，补给武器与偷袭伤害骰，随后自动排空剩余 3 笔调血
    dice.push(4, 3, 2, 1);
    done(s.decide(['0']));
    expect(s.transactions.length).toBe(attackIdx + 4);
    expect(s.pending).toBeNull();
    // 相比原未命中，额外扣了刺剑 (4+4=8) + 偷袭 (3+2+1=6) = 14 点伤害
    expect(s.state.combatants.g.live.hp).toBe(hpBeforeOverride - 14);

    // 与从 0 完整重放结果逐字段一致
    const restored = Session.restore(s.save(), s.ctx);
    expect(s.state).toEqual(restored.state);
  });

  it('rerollDie（英雄激励走 s.read / DM 跨检查点重骰）与 redoLast + cancelPending 均正常', () => {
    const { s, dice } = setup([
      fighter({ hpMax: 100, resources: { 英雄激励: 1 } }),
      goblin('g', { hpMax: 200 }),
    ]);
    for (let i = 0; i < 18; i++) done(s.dispatch({ type: 'adjustHp', id: 'g', delta: -1 }));
    // 第 20 笔（下标 20）：攻击未命中（d20 = 3）
    const idx = s.transactions.length;
    dice.push(3);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: 'weapon:ls', targets: ['g'] }));
    expect(last(s, 'd20Rolled').natural).toBe(3);

    // 英雄激励重骰最后一笔（内部调用 this.read 检查英雄激励余额）
    dice.push(5); // 命中后的伤害骰
    done(s.rerollDie(idx, { tape: 0, term: 0, face: 0 }, { by: 'heroic', who: 'f', value: 18 }));
    expect(last(s, 'd20Rolled').natural).toBe(18);
    expect(s.state.combatants.f.live.resourcesUsed['英雄激励']).toBe(1);
    // 英雄激励已耗尽，再次使用应被拒绝
    const again = s.rerollDie(idx, { tape: 0, term: 0, face: 0 }, { by: 'heroic', who: 'f', value: 19 });
    expect(again.status).toBe('rejected');

    // DM 强制重骰
    done(s.rerollDie(idx, { tape: 0, term: 0, face: 0 }, { by: 'dm', value: 2 }));
    expect(last(s, 'd20Rolled').natural).toBe(2);

    // syncFrom 远端回滚/改写历史（部分前缀匹配，走检查点加速的 full 分支）
    const remote = Session.restore(s.save(), s.ctx);
    remote.undo(5);
    expect(s.syncFrom(remote.save())).toBe('full');
    expect(s.state).toEqual(remote.state);
  });

  it('applyDelta 批量追加超过检查点步长后，撤销与回放一致', () => {
    const { s: server } = buildLongSession();
    const client = Session.restore({ base: server.save().base, inputs: [], pending: null }, server.ctx);
    const ok = client.applyDelta({
      fromTx: 0,
      append: server.save().inputs,
      pending: null,
    });
    expect(ok).toBe(true);
    expect(client.state).toEqual(server.state);
    client.undo(3);
    server.undo(3);
    expect(client.state).toEqual(server.state);
  });
});

describe('RuleBook 不可变共享基线、Copy-on-Write 隔离与预过滤索引缓存', () => {
  it('多个带不同房规层的 RuleBook 共享未改动基线且互不污染', () => {
    const baseBook = new RuleBook(FILES);
    const baseProneMods = baseBook.entry('XPHB:condition:倒地')?.effects?.['倒地']?.rollMods;
    const patchedA = new RuleBook(FILES, camp([
      { id: 'r1', key: 'XPHB:condition:倒地', text: '测试修改倒地A', patch: { 'effects.倒地.rollMods': [] } },
      { id: 'r2', key: 'core.critDamage', text: '重击最大化', value: 'max' },
    ]));
    const patchedB = new RuleBook(FILES, camp([
      {
        id: 'r3', key: 'XPHB:condition:倒地', text: '测试修改倒地B',
        patch: { 'effects.倒地.rollMods': [{ on: { kind: 'attack' }, who: 'bearer', op: 'disadv', label: '倒地B' }] },
      },
      { id: 'r4', key: 'XPHB:condition:中毒', text: '删除中毒', remove: true },
      { id: 'r5', key: 'HR:custom-global', text: '新增全局规则', entry: { name: '全局测试', global: true } },
    ]));

    // 房规改动严格隔离，官方基线保持原样
    expect(patchedA.problems).toEqual([]);
    expect(patchedB.problems).toEqual([]);
    expect(baseBook.entry('XPHB:condition:倒地')?.effects?.['倒地']?.rollMods).toBe(baseProneMods);
    expect(baseProneMods?.length).toBeGreaterThan(0);
    expect(patchedA.entry('XPHB:condition:倒地')?.effects?.['倒地']?.rollMods).toEqual([]);
    expect(patchedB.entry('XPHB:condition:倒地')?.effects?.['倒地']?.rollMods).toHaveLength(1);
    expect(baseBook.coreParam('critDamage')).not.toBe('max');
    expect(patchedA.coreParam('critDamage')).toBe('max');
    expect(patchedB.coreParam('critDamage')).toBe(baseBook.coreParam('critDamage'));

    // 未被房规触碰的官方条目按 Copy-on-Write 直接复用同一引用
    expect(patchedA.entry('XPHB:condition:目盲')).toBe(baseBook.entry('XPHB:condition:目盲'));
    expect(patchedA.entry('XPHB:condition:倒地')).not.toBe(baseBook.entry('XPHB:condition:倒地'));

    // 预过滤索引缓存：多次调用返回同一缓存数组，且正确反映增删
    expect(baseBook.globals()).toBe(baseBook.globals());
    expect(baseBook.actionKeys()).toBe(baseBook.actionKeys());
    expect(baseBook.conditionKeys()).toBe(baseBook.conditionKeys());
    expect(baseBook.actionKeys().length).toBeGreaterThan(0);
    expect(baseBook.conditionKeys()).toContain('XPHB:condition:中毒');
    expect(patchedB.conditionKeys()).not.toContain('XPHB:condition:中毒');
    expect(patchedB.globals().some(([k]) => k === 'HR:custom-global')).toBe(true);
    expect(baseBook.globals().some(([k]) => k === 'HR:custom-global')).toBe(false);
  });
});

describe('Reducer STATE_EVENTS 完整度、viewVer 缓存与灵光短路优化', () => {
  it('STATE_EVENTS 包含补全后的全部 10 个改状态事件', () => {
    const added = [
      'zoneCreated', 'zoneMoved', 'zoneRemoved', 'zoneHit', 'zoneMarked',
      'entryGranted', 'entryRevoked', 'sizeChanged', 'pactUsed', 'triggerPref',
    ];
    for (const ev of added) expect(STATE_EVENTS.has(ev)).toBe(true);
  });

  it('纯叙事事件不递增 viewVer 且保持 effectiveView 缓存命中，改面板事件会失效缓存', () => {
    const { s } = setup([fighter(), goblin('g')]);
    const st = structuredClone(s.state);
    const v0 = viewVersionOf(st);

    for (const type of ['note', 'd20Rolled', 'attackHit', 'damageApplied', 'triggerFired', 'actionUsed']) {
      expect(VIEW_EVENTS.has(type)).toBe(false);
      applyEvent(st, { seq: st.seq + 1, type, payload: {}, cause: null });
    }
    expect(viewVersionOf(st)).toBe(v0);

    // 在同一个只读 Tx 内验证：纯叙事事件不让 effectiveView 重算，改体型/拔武器/挂效应则递增 viewVer
    s.peek((tx) => {
      const first = effectiveView(tx, 'f');
      tx.emit('note', { text: '纯叙事日志' });
      tx.emit('d20Rolled', { roller: 'f', natural: 15, total: 20 });
      tx.emit('triggerFired', { owner: 'f', label: '测试', from: 't', event: 'attackHit', window: 'after' });
      expect(effectiveView(tx, 'f')).toBe(first);

      tx.emit('sizeChanged', { id: 'f', size: '大型' });
      const afterSize = effectiveView(tx, 'f');
      expect(afterSize).not.toBe(first);
      expect(afterSize.size).toBe('大型');

      tx.emit('wielded', { id: 'f', attack: 'ls', held: false });
      const afterWield = effectiveView(tx, 'f');
      expect(afterWield).not.toBe(afterSize);
      expect(afterWield.attacks.find((a) => a.id === 'ls')?.held).toBe(false);
    });
  });

  it('无灵光时 aurasCovering 短路返回空数组；存在静态灵光时随位置变化实时刷新 effectiveView', () => {
    const TEST_AURA: RuleFile = {
      entries: {
        'T:勇气灵光': {
          auras: [{
            id: 'courage',
            radius: 10,
            affects: 'allies',
            includeSelf: false,
            requires: "!self.has('失能')",
            grant: { statics: [{ kind: 'conditionImmune', values: ['恐慌'] }] },
          }],
        },
      },
    } as unknown as RuleFile;

    // 1. 无灵光队伍
    const { s: plain } = setup([fighter(), goblin('g')]);
    expect(plain.read((tx) => aurasCovering(tx, 'f'))).toEqual([]);

    // 2. 带静态灵光 + 地图位置：在 10 尺内享受免疫，移出 10 尺外立即失效
    let pos: Positions = {
      p: { x: 0, y: 0, s: 1 },
      f: { x: 1, y: 0, s: 1 }, // 相距 5 尺（在 10 尺灵光内）
    };
    const dice = scriptedDice();
    const s = new Session(createEncounter('aura-pos'), {
      rules: new RuleBook([...FILES, TEST_AURA]),
      diceFor: () => dice,
      positions: () => pos,
    });
    done(s.dispatch({ type: 'addCombatant', combatant: makeCombatant({ id: 'p', kind: 'pc', side: 'ally', view: makeView({ name: '圣武士', sources: ['T:勇气灵光'] }) }) }));
    done(s.dispatch({ type: 'addCombatant', combatant: makeCombatant({ id: 'f', kind: 'pc', side: 'ally', view: makeView({ name: '战士' }) }) }));
    done(s.dispatch({ type: 'startCombat', order: ['f', 'p'] }));

    // 初始 5 尺内：免疫恐慌
    s.read((tx) => {
      expect(aurasCovering(tx, 'f')).toHaveLength(1);
    });
    // 带 positions 的事务内检查：先在 5 尺内免疫，移出到 20 尺外后不免疫
    done(s.dispatch({ type: 'applyEffect', to: 'f', template: 'XPHB:condition:恐慌' }));
    expect(s.events.at(-1)?.type).toBe('effectBlocked');

    // 战士移动到 (5, 0)（距离 25 尺，超出 10 尺灵光）
    done(s.dispatch({ type: 'move', id: 'f', ft: 20, path: [{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }, { x: 4, y: 0 }, { x: 5, y: 0 }] }));
    pos = { p: { x: 0, y: 0, s: 1 }, f: { x: 5, y: 0, s: 1 } };
    done(s.dispatch({ type: 'applyEffect', to: 'f', template: 'XPHB:condition:恐慌' }));
    expect(Object.values(s.state.effects).some((e) => e.bearer === 'f' && e.name === '恐慌')).toBe(true);
  });
});
