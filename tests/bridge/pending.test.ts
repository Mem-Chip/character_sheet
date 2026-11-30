/**
 * 挂账（CARD-LIVE.md）：遭遇里的样子 → 挂账 → 归档写进卡；卡上的效应带进下一场遭遇。
 */
import { describe, expect, it } from 'vitest';
import { RuleBook, Session, createEncounter, makeCombatant, makeView, scriptedDice, type Combatant } from '../../src/combat';
import { ageEffects, applyPending, restEffects, carryEffects, effectLeft, effectsIntoEncounter, pendingOf, samePending, withPending } from '../../src/bridge/pending';
import { blankCharacter, type CharData } from '../../src/sheet';
import { FILES, done } from '../combat/helpers';

const ENC = { id: 'enc1', name: '地精洞', local: true };

function pc(id: string, extra: Partial<Combatant['base']> = {}): Combatant {
  const c = makeCombatant({ id, kind: 'pc', side: 'party', view: makeView({ name: id, hpMax: 30, ac: 12 }) });
  c.base = { ...c.base, resources: { 狂暴: 3, '物品:治疗药水': 2, 英雄激励: 1 }, sheetKeys: { 狂暴: 'ability:XPHB:野蛮人:狂暴' }, slots: { 1: 4 }, ...extra };
  return c;
}

function encounter() {
  const dice = scriptedDice();
  const s = new Session(createEncounter('enc1'), { rules: new RuleBook(FILES), diceFor: () => dice });
  done(s.dispatch({ type: 'addCombatant', combatant: pc('a') }));
  done(s.dispatch({ type: 'addCombatant', combatant: makeCombatant({ id: 'm', view: makeView({ name: '地精', hpMax: 10 }) }) }));
  return s;
}

const armor = (hours = 8) => ({ type: 'applyEffect' as const, to: 'a', name: '法师护甲', inline: { statics: [{ kind: 'ac' as const, bonus: 3 }] }, duration: { hours } });

describe('挂账', () => {
  it('每笔事务后的样子都能生成挂账；撤销后挂账跟着回去', () => {
    const s = encounter();
    const p0 = pendingOf(s.state, 'a', ENC, s.transactions.length)!;
    done(s.dispatch({ type: 'damage', id: 'a', amount: 7, damageType: '钝击' }));
    done(s.dispatch({ type: 'setUsage', id: 'a', resource: '狂暴', used: 1 }));
    const p1 = pendingOf(s.state, 'a', ENC, s.transactions.length)!;
    expect(p1.live.hp).toBe(23);
    expect(samePending(p0, p1)).toBe(false);
    s.undo(2);
    expect(samePending(p0, pendingOf(s.state, 'a', ENC, s.transactions.length))).toBe(true);
    expect(pendingOf(s.state, 'nobody', ENC, 0)).toBeNull();
  });

  it('归档：生命值、资源、法术位、英雄激励、消耗品、效应写进卡；写两遍结果一样', () => {
    const s = encounter();
    done(s.dispatch({ type: 'damage', id: 'a', amount: 5, damageType: '钝击' }));
    done(s.dispatch({ type: 'setUsage', id: 'a', resource: '狂暴', used: 2 }));
    done(s.dispatch({ type: 'setUsage', id: 'a', slot: 1, used: 1 }));
    done(s.dispatch({ type: 'setUsage', id: 'a', resource: '物品:治疗药水', used: 1 }));
    done(s.dispatch({ type: 'setUsage', id: 'a', resource: '英雄激励', used: 1 }));
    done(s.dispatch(armor()));
    const char: CharData = { ...blankCharacter(), inspiration: true, equipment: [{ name: '治疗药水', qty: 2 }, { name: '长剑' }] };
    const p = pendingOf(s.state, 'a', ENC, s.transactions.length)!;
    applyPending(char, p);
    const once = JSON.stringify(char);
    applyPending(char, p);
    expect(JSON.stringify(char)).toBe(once);
    expect(char.hp.current).toBe(25);
    expect(char.resources['ability:XPHB:野蛮人:狂暴'].used).toBe(2);
    expect(char.slots).toEqual({ 1: { used: 1 } });
    expect(char.inspiration).toBe(false);
    expect(char.equipment.find((e: { name: string }) => e.name === '治疗药水').qty).toBe(1);
    expect(char.effects.map((e: { name: string }) => e.name)).toEqual(['法师护甲']);
  });

  it('卡面显示 = 卡 + 挂账（副本）；原卡不变', () => {
    const s = encounter();
    done(s.dispatch({ type: 'damage', id: 'a', amount: 4, damageType: '钝击' }));
    const char = blankCharacter();
    const shown = withPending(char, pendingOf(s.state, 'a', ENC, 1));
    expect(shown.hp.current).toBe(26);
    expect(char.hp.current).toBeNull();
    expect(withPending(char, null)).toBe(char);
  });

  it('老遭遇的参与者没带资源键对照表：按卡上键的最后一段认', () => {
    const s = new Session(createEncounter('old'), { rules: new RuleBook(FILES), diceFor: () => scriptedDice() });
    done(s.dispatch({ type: 'addCombatant', combatant: pc('a', { sheetKeys: undefined }) }));
    done(s.dispatch({ type: 'setUsage', id: 'a', resource: '狂暴', used: 1 }));
    const char: CharData = { ...blankCharacter(), resources: { 'table:XPHB:野蛮人:狂暴': { used: 0 } } };
    applyPending(char, pendingOf(s.state, 'a', ENC, 1)!);
    expect(char.resources['table:XPHB:野蛮人:狂暴'].used).toBe(1);
  });
});

describe('效应带出遭遇、带进下一场', () => {
  it('有时限的带出来；按回合算的、别人给的没有时限的不带', () => {
    const s = encounter();
    done(s.dispatch(armor()));
    done(s.dispatch({ type: 'applyEffect', to: 'a', name: '被擒抱', inline: {}, duration: { manual: true }, source: 'm' }));
    done(s.dispatch({ type: 'applyEffect', to: 'a', name: '闪避', inline: {}, duration: { until: { at: 'turnStart', of: 'bearer' } } }));
    done(s.dispatch({ type: 'applyEffect', to: 'a', name: '诅咒', inline: {}, duration: { hours: 1 }, source: 'm' }));
    done(s.dispatch({ type: 'applyEffect', to: 'a', name: '力竭', inline: {}, duration: { manual: true } }));
    const out = carryEffects(s.state, 'a');
    expect(out.map((e) => e.name).sort()).toEqual(['力竭', '法师护甲', '诅咒'].sort());
    const curse = out.find((e) => e.name === '诅咒')!;
    expect(curse.source).toBeNull();
    expect(curse.sourceName).toBe('地精');
  });

  it('带进新遭遇：效应挂在新参与者身上，叠加照常算（AC +3）', () => {
    const s = encounter();
    done(s.dispatch(armor()));
    const carried = carryEffects(s.state, 'a');
    const s2 = new Session(createEncounter('enc2'), { rules: new RuleBook(FILES), diceFor: () => scriptedDice() });
    done(s2.dispatch({ type: 'addCombatant', combatant: pc('b'), effects: effectsIntoEncounter(carried, 'b') }));
    const effs = Object.values(s2.state.effects);
    expect(effs.map((e) => [e.name, e.bearer])).toEqual([['法师护甲', 'b']]);
    expect(s2.view('b').ac).toBe(15);
    // 撤销加人：效应一起没了
    s2.undo(1);
    expect(Object.keys(s2.state.effects)).toEqual([]);
  });

  it('时间流逝：长休 8 小时后 8 小时的效应到期，没时限的留着', () => {
    const s = encounter();
    done(s.dispatch(armor(8)));
    done(s.dispatch({ type: 'applyEffect', to: 'a', name: '祝福长效', inline: {}, duration: { hours: 24 } }));
    done(s.dispatch({ type: 'applyEffect', to: 'a', name: '力竭', inline: {}, duration: { manual: true } }));
    const carried = carryEffects(s.state, 'a');
    const { left, ended } = ageEffects(carried, 480);
    expect(ended).toEqual(['法师护甲']);
    expect(left.map((e) => e.name)).toEqual(['祝福长效', '力竭']);
    expect(effectLeft(left[0])).toBe('16 小时');
    expect(effectLeft(left[1])).toBe('直到解除');
  });

  it('长休：力竭降一级（到 0 消除），8 小时的到期；短休只过 1 小时', () => {
    const s = encounter();
    done(s.dispatch({ type: 'applyEffect', to: 'a', template: 'XPHB:condition:力竭' }));
    done(s.dispatch({ type: 'applyEffect', to: 'a', template: 'XPHB:condition:力竭' }));
    done(s.dispatch(armor(8)));
    const carried = carryEffects(s.state, 'a');
    expect(carried.find((e) => e.name === '力竭')!.state.level).toBe(2);
    const short = restEffects(carried, 'short');
    expect(short.left.length).toBe(2);
    const long1 = restEffects(carried, 'long');
    expect(long1.left.map((e) => [e.name, e.state.level])).toEqual([['力竭', 1]]);
    expect(long1.notes).toEqual(['「法师护甲」结束', '力竭降到 1 级']);
    expect(restEffects(long1.left, 'long')).toEqual({ left: [], notes: ['力竭消除'] });
  });
});
