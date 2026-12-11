// 引擎缺口第二批（datafy/engine-gaps.md 的 D / H / A / C / L / G）：判定谓词、伤害骰修正、本回合动作史、改写施法参数、武器改写、免费移动
import { describe, expect, it } from 'vitest';
import { effectiveView, type Entry, type Positions } from '../../src/combat';
import { LONGSWORD, done, evs, fighter, goblin, last, setup } from './helpers';

const KEY = 'TEST:能力';
/** 带一条自制条目的参与者（条目跟着 view 走，不用改规则书） */
const withEntry = (entry: Entry, extra: string[] = []) => ({ sources: [KEY, ...extra], entries: { [KEY]: entry } });

describe('判定谓词：roll.proficient / roll.spell', () => {
  it('熟练的技能检定才吃「9 以下当 10」（可靠才能）', () => {
    const { s, dice } = setup([fighter({
      pb: 3, skill: { 隐匿: 5, 运动: 3 }, prof: { skills: ['隐匿'], saves: [], expertise: [] },
      ...withEntry({ rollMods: [{ on: { kind: 'check' }, who: 'bearer', when: 'roll.proficient', op: 'minD20', value: 10, label: '可靠才能' }] }),
    })]);
    dice.push(3, 3);
    done(s.dispatch({ type: 'roll', roller: 'f', kind: 'check', ability: 'dex', skill: '隐匿' }));
    expect(last(s, 'd20Rolled').total).toBe(15);
    done(s.dispatch({ type: 'roll', roller: 'f', kind: 'check', ability: 'str', skill: '运动' }));
    expect(last(s, 'd20Rolled').total).toBe(6);
  });

  it('没有熟练表时按总值推（怪物）', () => {
    const { s, dice } = setup([goblin('g', {
      pb: 2, skill: { 隐匿: 6 },
      ...withEntry({ rollMods: [{ on: { kind: 'check' }, who: 'bearer', when: 'roll.proficient', op: 'add', value: 100, label: '测试' }] }),
    })]);
    dice.push(5);
    done(s.dispatch({ type: 'roll', roller: 'g', kind: 'check', ability: 'dex', skill: '隐匿' }));
    expect(last(s, 'd20Rolled').total).toBe(111);
  });

  it('对抗法术的豁免有优势，别的豁免没有（法术抗性）', () => {
    const save = (spell: boolean) => ({
      id: spell ? 'sp' : 'pl', name: spell ? '法术豁免' : '普通豁免', activation: 'action' as const, tags: spell ? ['spell'] : [],
      targeting: { type: 'creature' as const, count: 1 }, root: [{ kind: 'save' as const, ability: 'dex' as const, dc: 15 }],
    });
    const { s, dice } = setup([
      fighter(withEntry({ actions: [save(true), save(false)] })),
      goblin('g', withEntry({ rollMods: [{ on: { kind: 'save', spell: true }, who: 'bearer', op: 'adv', label: '法术抗性' }] })),
    ]);
    dice.push(5, 18, 5);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#sp`, targets: ['g'] }));
    expect(last(s, 'd20Rolled')).toMatchObject({ adv: true, natural: 18 });
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#pl`, targets: ['g'] }));
    expect(last(s, 'd20Rolled')).toMatchObject({ adv: false, natural: 5 });
  });
});

describe('对抗检定、念出抗性', () => {
  const entry: Entry = {
    actions: [{
      id: 'use', name: '虚张声势', activation: 'action', targeting: { type: 'creature', count: 1 },
      root: [{
        kind: 'contest', ability: 'cha', skill: '游说', vs: { ability: 'wis', skill: '洞悉' },
        onWin: [{ kind: 'applyEffect', template: 'XPHB:condition:魅惑', to: 'target', duration: { rounds: 1 } }],
      }],
    }, { id: 'look', name: '猎手感知', activation: 'action', targeting: { type: 'creature', count: 1 }, root: [{ kind: 'reveal' }] }],
  };
  it('高过对方才赢；打平算输', () => {
    const { s, dice } = setup([fighter({ skill: { 游说: 4 }, ...withEntry(entry) }), goblin('g', { skill: { 洞悉: 4 } })]);
    dice.push(10, 10);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#use`, targets: ['g'] }));
    expect(Object.values(s.state.effects).some((e) => e.bearer === 'g')).toBe(false);
    done(s.dispatch({ type: 'endCombat' }));
    dice.push(12, 10);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#use`, targets: ['g'] }));
    expect(Object.values(s.state.effects).some((e) => e.bearer === 'g' && e.name === '魅惑')).toBe(true);
  });
  it('reveal 把抗性 / 免疫写进日志', () => {
    const { s } = setup([fighter(withEntry(entry)), goblin('g', { resist: ['火焰'], immune: ['毒素'] })]);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#look`, targets: ['g'] }));
    const note = evs(s, 'note').map((n) => n.text).find((t: string) => t.includes('猎手感知'));
    expect(note).toContain('抗性：火焰');
    expect(note).toContain('伤害免疫：毒素');
  });
});

describe('伤害骰修正', () => {
  const hit = (dmg: string, type = '火焰') => ({
    id: 'hit', name: '打', activation: 'action' as const, targeting: { type: 'creature' as const, count: 1 },
    root: [{ kind: 'attack' as const, bonus: 100, onHit: [{ kind: 'damage' as const, dice: dmg, type }] }],
  });
  const reroll = (m: Record<string, unknown>) => ({
    id: 'rr', on: 'damageIncoming', role: 'actor' as const, window: 'before' as const, label: '重掷', modify: [{ op: 'rerollDamage', ...m } as never],
  });

  it('点数 ≤ 1 的重掷（弗莱格索斯之焰）', () => {
    const { s, dice } = setup([fighter(withEntry({ actions: [hit('3d6')], triggers: [reroll({ below: 1 })] })), goblin('g', { hpMax: 50 })]);
    dice.push(15, 1, 4, 1, 6, 5);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#hit`, targets: ['g'] }));
    expect(s.state.combatants.g.live.hp).toBe(50 - (6 + 4 + 5));
  });

  it('整组再掷一次取高（凶蛮打手）：新的更低就留旧的', () => {
    const { s, dice } = setup([fighter(withEntry({ actions: [hit('2d6 + 1')], triggers: [reroll({ keep: 'higher' })] })), goblin('g', { hpMax: 50 })]);
    dice.push(15, 5, 4, 1, 2);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#hit`, targets: ['g'] }));
    expect(s.state.combatants.g.live.hp).toBe(50 - 10);
    dice.push(15, 1, 2, 6, 6);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#hit`, targets: ['g'], force: true }));
    expect(s.state.combatants.g.live.hp).toBe(40 - 13);
  });

  it('flags.ignores 按类型无视抗性；loseResist 去掉抗性', () => {
    const { s, dice } = setup([fighter(withEntry({ actions: [hit('1d10'), { ...hit('1d10', '寒冷'), id: 'cold' }] })), goblin('g', { hpMax: 50, resist: ['火焰', '寒冷'] })]);
    done(s.dispatch({ type: 'applyEffect', to: 'f', inline: { name: '元素专精', flags: { ignores: ['resistance:火焰'] } } }));
    dice.push(15, 8, 15, 8);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#hit`, targets: ['g'] }));
    expect(s.state.combatants.g.live.hp).toBe(42);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#cold`, targets: ['g'], force: true }));
    expect(s.state.combatants.g.live.hp).toBe(38);
    done(s.dispatch({ type: 'applyEffect', to: 'g', inline: { name: '元素灾厄', statics: [{ kind: 'loseResist', values: ['寒冷'] }] } }));
    expect(s.peek((tx) => effectiveView(tx, 'g').resist)).toEqual(['火焰']);
  });
});

describe('本回合动作史', () => {
  it('usedThisTurn / attackedThisTurn / hitThisTurn，换回合作废', () => {
    const { s, dice } = setup([fighter({ attacks: [LONGSWORD] }), goblin('g', { hpMax: 50 }), goblin('h', { hpMax: 50 })]);
    done(s.dispatch({ type: 'startCombat', order: ['f', 'g', 'h'] }));
    dice.push(18, 5, 2);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: 'weapon:ls', targets: ['g'] }));
    const q = (expr: string) => s.peek((tx) => {
      const c = tx.state.combatants.f;
      return { used: c.turnLog?.used ?? [], attacked: c.turnLog?.attacked ?? [], hit: c.turnLog?.hit ?? [], expr };
    });
    const log = q('');
    expect(log.used).toContain('攻击');
    expect(log.attacked).toEqual(['g']);
    expect(log.hit).toEqual(['g']);
    expect(s.state.combatants.f.turnLog?.damaged).toEqual(['g']);
    done(s.dispatch({ type: 'nextTurn' }));
    expect(s.peek((tx) => tx.turnKey())).not.toBe(s.state.combatants.f.turnLog?.at);
  });

  it('表达式里读得到（疾风连击「本回合执行过攻击动作」）', () => {
    const { s, dice } = setup([fighter({
      attacks: [LONGSWORD],
      ...withEntry({ actions: [{ id: 'fb', name: '追击', activation: 'bonus', requires: "self.usedThisTurn('攻击')", targeting: { type: 'creature', count: 1 }, root: [{ kind: 'note', text: '追击' }] }] }),
    }), goblin('g', { hpMax: 50 })]);
    done(s.dispatch({ type: 'startCombat', order: ['f', 'g'] }));
    expect(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#fb`, targets: ['g'] }).status).toBe('rejected');
    dice.push(2);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: 'weapon:ls', targets: ['g'] }));
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#fb`, targets: ['g'] }));
  });
});

describe('改写施法参数', () => {
  const spell = (concentration: boolean): Entry => ({
    actions: [{
      id: 'cast', name: '测试咒', activation: 'action', tags: ['spell'], targeting: { type: 'creature', count: 3 },
      ...(concentration ? { concentration: { minutes: 1 } } : {}),
      root: [{
        kind: 'save', ability: 'dex', dc: 15,
        onFail: [{ kind: 'damage', dice: '4d6', type: '火焰', id: 'd' }], onSuccess: [{ kind: 'damage', ref: 'd', scale: 0.5 }],
      }],
    }],
  });
  const meta = (m: Record<string, unknown>) => ({
    id: 'mm', on: 'spellCast', role: 'actor' as const, window: 'before' as const, label: '超魔', do: [m as never],
  });

  it('免专注 + 持续时间翻倍', () => {
    const entry: Entry = {
      actions: [{ id: 'cast', name: '祝咒', activation: 'action', tags: ['spell'], concentration: { minutes: 1 }, targeting: { type: 'creature', count: 1 }, root: [{ kind: 'applyEffect', inline: { name: '祝福' }, to: 'target' }] }],
      triggers: [meta({ kind: 'modifyCast', noConcentration: true, durationMult: 2 })],
    };
    const { s } = setup([fighter(withEntry(entry)), goblin('g')]);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#cast`, targets: ['g'] }));
    const effs = Object.values(s.state.effects);
    expect(effs.some((e) => e.name === '专注' || e.key.includes('concentration'))).toBe(false);
    expect(effs.find((e) => e.name === '祝福')?.duration).toMatchObject({ minutes: 2 });
  });

  it('法术塑形：挑中的自动成功、不吃伤害', () => {
    const entry: Entry = { ...spell(false), triggers: [meta({ kind: 'chooseTargets', prompt: '护住谁', from: 'targets', count: 1, addTo: 'spare' })] };
    const { s, dice } = setup([fighter(withEntry(entry)), goblin('g', { hpMax: 40 }), goblin('h', { hpMax: 40 })]);
    const r = s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#cast`, targets: ['g', 'h'] });
    expect(r.status).toBe('pending');
    dice.push(2, 3, 3, 3, 3);
    done(s.decide(['h']));
    expect(s.state.combatants.h.live.hp).toBe(40);
    expect(s.state.combatants.g.live.hp).toBe(40 - 12);
  });
});

describe('武器改写（weaponMods）', () => {
  it('魔化武器 +1、橡棍术换属性和伤害骰', () => {
    const club = { id: 'cl', name: '木棒', bonus: 2, damage: '1d4', damageType: '钝击', melee: true, ranged: false, finesse: false, ability: 'str' as const };
    const { s } = setup([fighter({ score: { str: 10, wis: 18 }, pb: 2, spell: { dc: 14, atk: 6, mod: 4, ability: 'wis' }, attacks: [LONGSWORD, club] })]);
    done(s.dispatch({ type: 'applyEffect', to: 'f', inline: { name: '魔化武器', weaponMods: [{ weapon: 'ls', bonus: 1 }] } }));
    done(s.dispatch({ type: 'applyEffect', to: 'f', inline: { name: '橡棍术', weaponMods: [{ names: ['木棒', '长棍'], ability: 'spell', die: '1d8', damageType: '力场' }] } }));
    const rows = s.peek((tx) => effectiveView(tx, 'f').attacks);
    expect(rows.find((a) => a.id === 'ls')).toMatchObject({ bonus: 6, damage: '1d8 + 4', magic: true });
    expect(rows.find((a) => a.id === 'cl')).toMatchObject({ bonus: 6, damage: '1d8 + 4', ability: 'wis', damageType: '力场' });
  });
});

describe('凭空出现的临时武器（weaponAdds）', () => {
  it('幽影刃（真数据）：3 环施展攻击栏多一行 3d8 心灵、灵巧取敏捷；用它攻击；专注结束这一行就没了', () => {
    const { s, dice } = setup([fighter({ score: { str: 10, dex: 16 }, pb: 2, slots: { 3: 1 }, spell: { dc: 13, atk: 5, mod: 3, ability: 'int' }, sources: ['XGE:spell:幽影刃'] }), goblin('g', { hpMax: 50, ac: 10 })]);
    done(s.dispatch({ type: 'startCombat', order: ['f', 'g'] }));
    done(s.dispatch({ type: 'useAction', actor: 'f', action: 'XGE:spell:幽影刃#cast', targets: ['f'], slotLevel: 3 }));
    const row = s.peek((tx) => effectiveView(tx, 'f').attacks).find((a) => a.name === '幽影刃')!;
    expect(row).toMatchObject({ bonus: 5, damage: '3d8 + 3', damageType: '心灵', ability: 'dex', finesse: true, magic: true, range: 20, long: 60 });
    dice.push(15, 4, 4, 4);
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `weapon:${row.id}`, targets: ['g'] }));
    expect(s.state.combatants.g.live.hp).toBe(50 - (12 + 3));
    done(s.dispatch({ type: 'endConcentration', id: 'f' }));
    expect(s.peek((tx) => effectiveView(tx, 'f').attacks).some((a) => a.name === '幽影刃')).toBe(false);
  });
});

describe('免费移动（move 节点 mode: walk）', () => {
  it('给盟友一笔不花自己移动力、不引借机攻击的移动', () => {
    const positions = { current: { f: { x: 0, y: 0, s: 1 }, a: { x: 1, y: 0, s: 1 }, g: { x: 2, y: 0, s: 1 } } as Positions };
    const entry: Entry = { actions: [{ id: 'go', name: '灵感织衣', activation: 'bonus', targeting: { type: 'creature', count: 1 }, root: [{ kind: 'move', mode: 'walk', ft: 15, provoke: false }] }] };
    const { s } = setup([fighter(withEntry(entry)), fighter({ name: '盟友' }, 'a'), goblin('g', { hpMax: 30 })], { positions });
    done(s.dispatch({ type: 'startCombat', order: ['f', 'a', 'g'] }));
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#go`, targets: ['a'] }));
    const before = s.state.combatants.a.economy.move;
    done(s.dispatch({ type: 'move', id: 'a', ft: 10, path: [{ x: 1, y: 0 }, { x: 1, y: 1 }, { x: 1, y: 2 }] }));
    expect(s.state.combatants.a.economy.move).toBe(before);
    expect(s.state.combatants.a.freeMove?.ft).toBe(5);
    expect(evs(s, 'attackHit').length + evs(s, 'attackMissed').length).toBe(0);
  });

  it('对照：provoke 不关时照样会引借机攻击', () => {
    const positions = { current: { f: { x: 0, y: 0, s: 1 }, a: { x: 1, y: 0, s: 1 }, g: { x: 2, y: 0, s: 1 } } as Positions };
    const entry: Entry = { actions: [{ id: 'go', name: '走', activation: 'bonus', targeting: { type: 'creature', count: 1 }, root: [{ kind: 'move', mode: 'walk', ft: 15 }] }] };
    const { s } = setup([fighter(withEntry(entry)), fighter({ name: '盟友' }, 'a'), goblin('g', { hpMax: 30 })], { positions });
    done(s.dispatch({ type: 'startCombat', order: ['f', 'a', 'g'] }));
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `${KEY}#go`, targets: ['a'] }));
    const r = s.dispatch({ type: 'move', id: 'a', ft: 10, path: [{ x: 1, y: 0 }, { x: 1, y: 1 }, { x: 1, y: 2 }] });
    expect(r.status).toBe('pending');
    expect(r.status === 'pending' && r.decision.prompt).toContain('离开了');
  });
});
