// 自制法术：资料库里新写的法术带一份 5etools 格式的法术记录（自制书的 spell），
// 合进人物卡的法术表（勾了的职业能学 / 准备），进战斗的键是 `HB-<id>:spell:<名字>`，战斗数据按这个键写就对上
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  blankSpellForm, brewSpellKeys, checkBrew, checkItem, formOfSpell, homeRulesOf, houseRulesOf, normalizeBrew, shareStateOf, spellOfForm,
  type LibraryItem,
} from '../../src/library';
import { blankCharacter, classSpells, type CharData, type Json, type SheetEnv } from '../../src/sheet';
import { createNodeEnv } from '../../src/sheet/node-env';
import { hasLocalData } from '../../src/sheet/node-provider';
import { combatantFromSheet, sourceKeys } from '../../src/bridge/from-sheet';
import { RuleBook, Session, createEncounter, encounterLayers, makeCombatant, makeView, scriptedDice } from '../../src/combat';
import { FILES, done, last } from '../combat/helpers';

const NAME = '星屑飞弹';
const SRC = 'HB-SPELL1234';
const KEY = `${SRC}:spell:${NAME}`;
const form = { ...blankSpellForm(), level: 1, school: 'V', range: 'feet', rangeFt: 90, classes: ['法师', '术士'], higher: '每高一环多一发。' };
const RAW = { spell: [spellOfForm(form, NAME, '你射出三颗星屑。\n每颗造成 1d4 点光耀伤害。')] };

const ENTRY = {
  name: NAME,
  actions: [{
    id: 'cast', name: NAME, activation: 'action', tags: ['spell', 'magical'], cost: [{ slot: { min: 1 } }],
    targeting: { type: 'creature', count: 1, range: 90 },
    root: [{ kind: 'damage', dice: '7', type: '光耀' }],
  }],
};
const item = (): LibraryItem => ({
  id: 'hr-spell1234', kind: 'spell', name: NAME, text: '', by: 'hand', reviewed: true, brew: normalizeBrew(RAW as Json, SRC),
  parts: [{ id: 'hr-sp000001', key: KEY, name: NAME, combat: { entry: ENTRY } }],
});

describe('自制法术的结构', () => {
  it('表单 → 法术记录：过检查，补上来源，键是「来源:spell:名字」', () => {
    expect(checkBrew(RAW)).toEqual([]);
    const b = normalizeBrew(RAW as Json, SRC);
    expect(b.subclass).toEqual([]);
    expect(b.spell?.[0]).toMatchObject({ name: NAME, source: SRC, level: 1, school: 'V', class: ['法师', '术士'] });
    expect(b.spell?.[0].range).toEqual({ type: 'point', distance: { type: 'feet', amount: 90 } });
    expect(b.spell?.[0].entries).toEqual(['你射出三颗星屑。', '每颗造成 1d4 点光耀伤害。']);
    expect(brewSpellKeys(b).map((k) => k.key)).toEqual([KEY]);
  });

  it('法术记录 → 表单：读回来和原来一样', () => {
    expect(formOfSpell(RAW.spell[0])).toEqual(form);
    const conc = spellOfForm({ ...form, dur: 'timed', durN: 10, durUnit: 'minute', concentration: true, ritual: true }, NAME, 'x');
    expect(formOfSpell(conc)).toMatchObject({ dur: 'timed', durN: 10, durUnit: 'minute', concentration: true, ritual: true });
  });

  it('检查：名字里的冒号、环阶、学派、职业名', () => {
    const bad = checkBrew({ spell: [{ ...RAW.spell[0], name: 'a:b', level: 12, school: 'X', class: ['猎人'] }] }).join('\n');
    expect(bad).toContain('「:」');
    expect(bad).toContain('level');
    expect(bad).toContain('school');
    expect(bad).toContain('class');
  });

  it('服务器检查：存得下；它自己的法术键不算覆盖官方（挂到战役直接生效），战斗数据按这个键出房规', () => {
    const { item: it, problems } = checkItem({ ...item(), brew: RAW }, 'hr-spell1234');
    expect(problems).toEqual([]);
    expect(it!.brew!.spell![0].source).toBe(SRC);
    expect(shareStateOf(it!)).toBe('auto');
    expect(houseRulesOf(it!).map((r) => r.key)).toEqual([KEY]);
    // 只有战斗数据：不进卡面（以前的「HR: 新内容」会变成卡上要勾的一条特性，勾了也不是法术）
    expect(homeRulesOf(it!)).toEqual([]);
  });
});

const chars = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', 'fixtures', 'chars.json'), 'utf8')) as Array<{ id: string; char: CharData }>;
const wizard = (): CharData => ({ ...blankCharacter(), ...structuredClone(chars.find((c) => c.id === 'wizard3-evoker')!.char) });

describe.skipIf(!hasLocalData())('自制法术接进人物卡和战斗', () => {
  let env: SheetEnv;
  beforeAll(async () => {
    env = await createNodeEnv();
    await env.store.ensureMany(['spellsXphb', 'spellsSources']);
  });
  afterEach(() => { env.userBrew = () => []; env.campaignOf = () => null; });

  it('勾了的职业的法术列表里有它，没勾的没有', async () => {
    env.userBrew = () => [item().brew!];
    await env.useCampaign(null);
    expect(classSpells(env, '法师').map((s) => s.name)).toContain(NAME);
    expect(classSpells(env, '术士').map((s) => s.name)).toContain(NAME);
    expect(classSpells(env, '牧师').map((s) => s.name)).not.toContain(NAME);
    expect(env.store.spellByName(NAME)?.source).toBe(SRC);
  });

  it('战役里的卡只用战役挂着的自制书', async () => {
    env.userBrew = () => [item().brew!];
    env.campaignOf = () => ({ sources: [], homerules: [] });
    await env.compute({ ...wizard(), _campaign: 'c1' } as CharData);
    expect(classSpells(env, '法师').map((s) => s.name)).not.toContain(NAME);
    env.campaignOf = () => ({ sources: [], homerules: [], brew: [item().brew!] });
    await env.compute({ ...wizard(), _campaign: 'c1' } as CharData);
    expect(classSpells(env, '法师').map((s) => s.name)).toContain(NAME);
  });

  it('准备了它的法师：进战斗带上 HB 键，按资料库的战斗数据施放（花 1 环法术位）', async () => {
    env.userBrew = () => [item().brew!];
    const c = wizard();
    c.spells = [...(c.spells ?? []), { name: NAME, prepared: true, cls: '法师' }];
    const sheet = await env.compute(c);
    expect(sourceKeys(env, c)).toContain(KEY);

    const dice = scriptedDice();
    const rules = new RuleBook(FILES, encounterLayers([], [{ name: '我', rules: houseRulesOf(item()) }]));
    const s = new Session(createEncounter('bs'), { rules, diceFor: () => dice });
    done(s.dispatch({ type: 'addCombatant', combatant: combatantFromSheet(env, c, sheet, { id: 'w' }) }));
    done(s.dispatch({ type: 'addCombatant', combatant: makeCombatant({ id: 'g', view: makeView({ name: '地精', ac: 12, hpMax: 30 }) }) }));
    done(s.dispatch({ type: 'useAction', actor: 'w', action: `${KEY}#cast`, targets: ['g'], slotLevel: 1 }));
    expect(last(s, 'damageApplied').total).toBe(7);
    expect(s.state.combatants.w.live.slotsUsed[1]).toBe(1);
  });
});
