/**
 * 静态层 × 动态层：真实角色卡 → 战斗参与者 → 战斗 → 结果写回角色卡 → 重算。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { combatantFromSheet, syncLiveToChar, viewFromSheet } from '../../src/bridge/from-sheet';
import { RuleBook, Session, createEncounter, makeCombatant, makeView, scriptedDice, type RuleFile } from '../../src/combat';
import { blankCharacter, type CharData, type SheetEnv } from '../../src/sheet';
import { createNodeEnv } from '../../src/sheet/node-env';
import { hasLocalData } from '../../src/sheet/node-provider';
import { FILES, SCIMITAR, done, evs, last, pending } from '../combat/helpers';
import spellsJson from '../../data/dyn/spells.json';
import featuresJson from '../../data/dyn/features.json';
import aiFeatures from '../../data/dyn/ai/features.json';
import aiSpells from '../../data/dyn/ai/spells.json';
import aiBooks from '../../data/dyn/ai/books.json';
import { buildTask } from '../../tools/factory/sources';

const chars = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', 'fixtures', 'chars.json'), 'utf8')) as Array<{ id: string; char: object }>;
const fixture = (id: string, patch: Record<string, unknown> = {}): CharData =>
  ({ ...blankCharacter(), ...structuredClone(chars.find((c) => c.id === id)!.char), ...patch });

describe.skipIf(!hasLocalData())('真实角色卡进战斗', () => {
  let env: SheetEnv;
  beforeAll(async () => { env = await createNodeEnv(); });

  async function encounter(pcs: Array<{ id: string; char: CharData }>, monsters: Array<{ id: string; ac?: number; hp?: number }>) {
    const dice = scriptedDice();
    const s = new Session(createEncounter('it'), { rules: new RuleBook(FILES), diceFor: () => dice });
    const sheets: Record<string, Record<string, unknown>> = {};
    for (const p of pcs) {
      sheets[p.id] = await env.compute(p.char);
      done(s.dispatch({ type: 'addCombatant', combatant: combatantFromSheet(env, p.char, sheets[p.id], { id: p.id }) }));
    }
    for (const m of monsters) {
      done(s.dispatch({
        type: 'addCombatant',
        combatant: makeCombatant({ id: m.id, view: makeView({ name: `地精${m.id}`, score: { dex: 14 }, ac: m.ac ?? 15, hpMax: m.hp ?? 50, attacks: [SCIMITAR] }) }),
      }));
    }
    return { s, dice, sheets };
  }

  it('战斗里拔出 / 收起武器：用背包里的武器攻击自动拔出，收起写回卡上的装备槽', async () => {
    const char = fixture('fighter5-plate');
    char.equipment = [...char.equipment, { name: '匕首', qty: 1 }];
    const { s, dice, sheets } = await encounter([{ id: 'f', char }], [{ id: 'g', hp: 80 }]);
    const row = (n: string) => s.view('f').attacks.find((a) => a.name === n)!;
    expect(row('长剑').held).toBe(true);
    expect(row('匕首').held).toBe(false);
    done(s.dispatch({ type: 'startCombat', order: ['f', 'g'] }));
    // 收起长剑，空出右手；再用匕首攻击 → 自动拔出
    done(s.dispatch({ type: 'wield', id: 'f', attack: row('长剑').id, held: false }));
    expect(row('长剑').held).toBe(false);
    dice.push(1);   // 没打中
    done(s.dispatch({ type: 'useAction', actor: 'f', action: `weapon:${row('匕首').id}`, targets: ['g'] }));
    expect(row('匕首').held).toBe(true);
    expect(evs(s, 'note').some((e) => String(e.text).includes('拔出 匕首'))).toBe(true);
    syncLiveToChar(char, s.state, 'f');
    const slot = (n: string) => (char.equipment as Array<{ name: string; slot?: string | null }>).find((e) => e.name === n)?.slot ?? null;
    expect(slot('长剑')).toBeNull();
    expect(slot('匕首')).toBe('右手');
  });

  it('每个测试角色都能转成战斗参与者，条目键都在规则书里能找到或是纯静态条目', async () => {
    for (const { id } of chars) {
      const char = fixture(id);
      const sheet = await env.compute(char);
      const v = viewFromSheet(env, char, sheet);
      expect(v.hpMax, id).toBeGreaterThan(0);
      expect(v.ac, id).toBeGreaterThan(0);
      for (const a of v.attacks) expect(a.damage, `${id} ${a.name}`).toMatch(/^\d+d\d+( [+-] \d+)?$|^0$/);
    }
  });

  it('动态条目里花的资源，在拥有它的测试角色身上都有对应的资源池（id 对得上、上限算得出来）', async () => {
    const rules = new RuleBook([aiBooks, aiFeatures, aiSpells, ...FILES] as unknown as RuleFile[]);   // 手写 + AI 生成的都查
    // 只在有某项能力时才走的分支（`when: "self.hasSource('…')"`，疾风连击里生杀予夺的选项）：没有那项能力就不查
    const spends = (x: unknown, out: Set<string>, has: string[] = []): Set<string> => {
      if (Array.isArray(x)) x.forEach((y) => spends(y, out, has));
      else if (x && typeof x === 'object') {
        const o = x as Record<string, unknown>;
        const gates = typeof o.when === 'string' ? [...o.when.matchAll(/hasSource\('([^']+)'\)/g)].map((m) => m[1]) : [];
        if (gates.some((g) => g.includes(':') && !has.includes(g))) return out;
        if (typeof o.resource === 'string') out.add(o.resource);
        if (o.kind === 'resource' && typeof o.id === 'string') out.add(o.id);
        Object.values(o).forEach((y) => spends(y, out, has));
      } else if (typeof x === 'string') {
        for (const m of x.matchAll(/resource\('([^']+)'\)/g)) out.add(m[1]);
      }
      return out;
    };
    let checked = 0;
    for (const { id } of chars) {
      const char = fixture(id);
      const v = viewFromSheet(env, char, await env.compute(char));
      for (const key of v.sources) {
        const e = rules.entry(key);
        if (!e || e.global) continue;
        for (const r of spends(e, new Set(), v.sources)) {
          expect(Object.keys(v.resources), `${id} 的「${key}」要花「${r}」`).toContain(r);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(5);
  });

  it('每条动态数据的键都对得上站点数据里真实的法术 / 特性 / 专长 / 种族（名字写错就永远不会生效）', async () => {
    const keys = [spellsJson, featuresJson, aiFeatures, aiSpells, aiBooks].flatMap((f) => Object.keys((f as { entries: object }).entries))
      .filter((k) => !k.startsWith('XPHB:rule:'));
    for (const k of keys) await expect(buildTask(env, 'x', k), k).resolves.toMatchObject({ key: k });
  }, 30_000);   // 动态数据多了以后要几秒

  it('选出来的可选特性（魔能祈唤）是能力来源：静态授予生效，战斗引擎也看得到', async () => {
    const char = fixture('warlock2-invocations');
    const v = viewFromSheet(env, char, await env.compute(char));
    expect(v.sources).toContain('XPHB:幽影护甲');
    expect(v.sources).toContain('XPHB:spell:法师护甲');   // 幽影护甲授予的法术
    expect(v.resources).not.toHaveProperty('祈唤');      // 「已知祈唤数」不是可消耗的资源
  });

  it('攻击动作里攻击几次按能力数据算：战士 5 / 11 / 20 级 2 / 3 / 4 次；饥渴魔刃 2 次、再加灭世魔刃 3 次', async () => {
    const per = async (c: CharData) => viewFromSheet(env, c, await env.compute(c)).attacksPerAction;
    const fighter = (level: number) => fixture('fighter5-plate', { classes: [{ name: '战士', level, subclass: '勇士' }] });
    expect(await per(fighter(4))).toBe(1);
    expect(await per(fighter(5))).toBe(2);
    expect(await per(fighter(11))).toBe(3);
    expect(await per(fighter(20))).toBe(4);
    const warlock = (level: number, picks: string[]) => fixture('warlock2-invocations', {
      classes: [{ name: '魔契师', level, subclass: '' }],
      decisions: { 'XPHB:魔契师:魔契师:0#opt-EI': ['刃之魔契', ...picks] },
    });
    expect(await per(warlock(5, ['饥渴魔刃']))).toBe(2);
    expect(await per(warlock(12, ['饥渴魔刃', '灭世魔刃']))).toBe(3);
  });

  it('子职给的始终准备法术（奉献之誓的誓约法术）进战斗', async () => {
    const char = fixture('paladin6');
    const v = viewFromSheet(env, char, await env.compute(char));
    const sub = (char._resolved?.subclassSpells || []) as Array<{ name: string }>;
    expect(sub.length).toBeGreaterThan(0);
    for (const g of sub) expect(v.sources.some((k) => k.endsWith(':spell:' + g.name)), g.name).toBe(true);
  });

  it('游荡者 5：刺剑 +6（修掉的熟练 bug）、偷袭读职业表 3d6、精通「侵扰」', async () => {
    const { s, dice } = await encounter([{ id: 'r', char: fixture('rogue5') }], [{ id: 'g' }]);
    const v = s.view('r');
    expect(v.attacks[0]).toMatchObject({ name: '刺剑', bonus: 6, damage: '1d8 + 3', mastery: '侵扰', finesse: true });
    expect(v.classTable['偷袭']).toBe('3d6');

    dice.push(14);
    const d = pending(s.dispatch({ type: 'useAction', actor: 'r', action: 'weapon:刺剑#0', targets: ['g'] }));
    expect(d.options[0].label).toContain('偷袭');
    const cs = pending(s.decide(['0']));
    // 5 级起偷袭后问诡诈打击：选「不用」
    expect(cs.prompt).toContain('诡诈打击');
    dice.push(5, 1, 2, 3);
    done(s.decide([cs.options.find((o) => o.label === '不用')!.id]));
    expect(last(s, 'd20Rolled').total).toBe(20);
    expect(last(s, 'damageApplied').total).toBe(5 + 3 + 6);
    expect(Object.values(s.state.effects).some((e) => e.name === '侵扰' && e.bearer === 'r')).toBe(true);
  });

  it('野蛮人 3：狂暴扣职业表的次数、加狂暴伤害；结果写回角色卡后重算，剩余次数对得上', async () => {
    const char = fixture('barbarian3-unarmored');
    const { s, dice, sheets } = await encounter([{ id: 'b', char }], [{ id: 'g', ac: 10 }]);
    expect(s.view('b').resources['狂暴']).toBe(3);
    done(s.dispatch({ type: 'useAction', actor: 'b', action: 'XPHB:野蛮人:狂暴:1#enter' }));
    dice.push(10, 6);
    done(s.dispatch({ type: 'useAction', actor: 'b', action: 'weapon:巨斧#0', targets: ['g'] }));
    expect(last(s, 'damageApplied').total).toBe(6 + 3 + 2);
    done(s.dispatch({ type: 'damage', id: 'b', amount: 12, damageType: '挥砍' }));
    expect(s.state.combatants.b.live.hp).toBe(35 - 6);

    syncLiveToChar(char, s.state, 'b');
    expect(char.hp.current).toBe(29);
    const again = await env.compute(char);
    const rage = again._resources.find((r: { name: string }) => r.name === '狂暴次数');
    expect(rage).toMatchObject({ max: 3, used: 1, left: 2 });
  });

  it('法师 3：准备了护盾术就能用反应；法术位写回角色卡', async () => {
    const char = fixture('wizard3-evoker', { spells: [{ name: '护盾术', prepared: true }, { name: '火球术', prepared: true }] });
    const { s, dice, sheets } = await encounter([{ id: 'w', char }], [{ id: 'g' }]);
    expect(s.view('w').sources).toContain('XPHB:spell:护盾术');
    dice.push(9);   // 9 + 4 = 13 ≥ AC 12，命中
    const d = pending(s.dispatch({ type: 'useAction', actor: 'g', action: 'weapon:sc', targets: ['w'] }));
    expect(d.to).toBe('w');
    done(s.decide(['0']));
    expect(evs(s, 'attackMissed')).toHaveLength(1);
    syncLiveToChar(char, s.state, 'w');
    expect(char.slots).toEqual({ 1: { used: 1 } });
  });

  it('圣武士 6：守护灵光覆盖盟友的豁免', async () => {
    const { s, dice } = await encounter([
      { id: 'p', char: fixture('paladin6') },
      { id: 'f', char: fixture('fighter5-plate') },
    ], []);
    dice.push(10);
    const d = pending(s.dispatch({ type: 'roll', roller: 'f', kind: 'save', ability: 'wis', dc: 15 }));
    expect(d.questions![0].text).toMatch(/灵光/);
    done(s.decide({ [d.questions![0].id]: true }));
    const r = last(s, 'd20Rolled');
    // 圣武士魅力 17（15 + 背景 2）→ +3
    expect(r.mods.map((m: { label: string }) => m.label)).toContain('守护灵光');
    expect(r.total).toBe(10 + s.view('f').save.wis + 3);
  });

  it('战士 5：战斗中花生命骰回血、短休回短休资源，并把生命骰消耗写回角色卡', async () => {
    const char = fixture('fighter5-plate');
    const { s, dice, sheets } = await encounter([{ id: 'f', char }], []);
    const maxHp = s.view('f').hpMax;
    done(s.dispatch({ type: 'damage', id: 'f', amount: 20, damageType: '挥砍' }));
    expect(s.state.combatants.f.live.hp).toBe(maxHp - 20);

    // 花掉 1 次动作如潮（短休恢复）
    const surgeId = Object.keys(s.view('f').resources)[0];
    done(s.dispatch({ type: 'setUsage', id: 'f', resource: surgeId, used: 1 }));
    expect(s.state.combatants.f.live.resourcesUsed[surgeId]).toBe(1);

    // 花 1 颗 d10 生命骰回血：掷出 6 + 体质调整值
    const conMod = s.view('f').mod.con;
    dice.push(6);
    done(s.dispatch({ type: 'spendHitDie', id: 'f', faces: 10 }));
    expect(s.state.combatants.f.live.hp).toBe(maxHp - 20 + Math.max(1, 6 + conMod));
    expect(s.state.combatants.f.live.hitDiceUsed?.[10]).toBe(1);

    // 短休：动作如潮恢复，生命骰消耗保持不变
    done(s.dispatch({ type: 'rest', ids: ['f'], kind: 'short' }));
    expect(s.state.combatants.f.live.resourcesUsed[surgeId] ?? 0).toBe(0);
    expect(s.state.combatants.f.live.hitDiceUsed?.[10]).toBe(1);

    syncLiveToChar(char, s.state, 'f');
    expect(char.hitDiceSpent?.[10]).toBe(1);
    expect(char.hp.current).toBe(maxHp - 20 + Math.max(1, 6 + conMod));
  });

  it('英雄激励：卡上有就带进战斗，掷 d20 后能花掉重骰，用掉写回卡；长休只有人类（适应力）会再得到', async () => {
    const human = fixture('fighter5-plate', { inspiration: true });   // 人类
    const gnome = fixture('rogue5');                                   // 侏儒，没有激励
    const { s, dice, sheets } = await encounter([{ id: 'f', char: human }, { id: 'r', char: gnome }], []);
    expect(s.state.combatants.f.live.resourcesUsed['英雄激励'] ?? 0, '有激励 = 没用掉').toBe(0);
    expect(s.state.combatants.r.live.resourcesUsed['英雄激励'], '没有激励 = 用掉了 1').toBe(1);

    // 侏儒掷检定，事后想重骰：没有英雄激励，不行
    dice.push(3);
    done(s.dispatch({ type: 'roll', roller: 'r', kind: 'check', ability: 'str' }));
    expect(s.rerollDie(s.transactions.length - 1, { tape: 0, term: 0, face: 0 }, { by: 'heroic', who: 'r' }).status).toBe('rejected');
    // 人类掷检定，事后在日志里点那颗 d20 用英雄激励重骰
    dice.push(2, 17);
    done(s.dispatch({ type: 'roll', roller: 'f', kind: 'check', ability: 'str' }));
    done(s.rerollDie(s.transactions.length - 1, { tape: 0, term: 0, face: 0 }, { by: 'heroic', who: 'f' }));
    expect(last(s, 'd20Rolled')?.natural, '用了新掷的那颗').toBe(17);
    expect(s.state.combatants.f.live.resourcesUsed['英雄激励']).toBe(1);
    syncLiveToChar(human, s.state, 'f');
    expect(human.inspiration).toBe(false);

    // 长休：人类重新得到，侏儒还是没有
    done(s.dispatch({ type: 'rest', ids: ['f', 'r'], kind: 'long' }));
    expect(s.state.combatants.f.live.resourcesUsed['英雄激励'] ?? 0).toBe(0);
    expect(s.state.combatants.r.live.resourcesUsed['英雄激励']).toBe(1);
    syncLiveToChar(human, s.state, 'f');
    syncLiveToChar(gnome, s.state, 'r');
    expect(human.inspiration).toBe(true);
    expect(gnome.inspiration).toBe(false);
  });
});
