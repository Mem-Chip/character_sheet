// 装备槽：老卡自动放槽、写了槽的照写、双手武器占两只手、杂物不自动装备；人物卡上只有手上的武器算 held
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { assignSlots, slotsFor } from '../../src/sheet/slots';
import { createNodeEnv } from '../../src/sheet/node-env';
import { hasLocalData } from '../../src/sheet/node-provider';
import type { CharData, Json, SheetEnv } from '../../src/sheet';

const LONGSWORD = { name: '长剑', weapon: true, type: 'M|XPHB', property: ['V|XPHB'] };
const GREATSWORD = { name: '巨剑', weapon: true, type: 'M|XPHB', property: ['H|XPHB', '2H|XPHB'] };
const LONGBOW = { name: '长弓', weapon: true, type: 'R|XPHB', property: ['A|XPHB', 'H|XPHB', '2H|XPHB'] };
const DAGGER = { name: '匕首', weapon: true, type: 'M|XPHB', property: ['F|XPHB', 'L|XPHB', 'T|XPHB'] };
const SHIELD = { name: '盾牌', type: 'S|XPHB', armor: false };
const CHAIN = { name: '链甲', type: 'HA|XPHB', armor: true };
const ROPE = { name: '麻绳', type: 'G|XPHB' };
const RING = { name: '防护戒指', type: 'RG|DMG', rarity: 'rare', reqAttune: true };
const BOOTS = { name: '精灵靴', type: 'W|DMG', rarity: 'uncommon' };

const it_ = (ent: Json, extra: Json = {}) => ({ name: String(ent.name), equipped: true, _ent: ent, ...extra });

describe('assignSlots', () => {
  it('老卡（只有 equipped）：护甲 → 身体，盾牌 → 左手，近战武器 → 右手，第二件护甲 / 放不下的武器回背包', () => {
    const out = assignSlots([it_(LONGBOW), it_(LONGSWORD), it_(SHIELD), it_(CHAIN), it_({ ...CHAIN, name: '板甲' })]);
    expect(out).toEqual([null, '右手', '左手', '身体', null]);
  });

  it('双手武器占两只手；手上有东西就放不下', () => {
    expect(assignSlots([it_(GREATSWORD)])).toEqual(['双手']);
    expect(assignSlots([it_(DAGGER, { slot: '右手' }), it_(GREATSWORD)])).toEqual(['右手', null]);
  });

  it('写了槽的照写；同一个槽冲突时后来的换到另一只手，再不行回背包', () => {
    const out = assignSlots([it_(DAGGER, { slot: '左手' }), it_(LONGSWORD, { slot: '左手' }), it_({ ...DAGGER, name: '短剑' }, { slot: '左手' })]);
    expect(out).toEqual(['左手', '右手', null]);
  });

  it('杂物不自动装备；魔法戒指放「随身」；靴子放脚部', () => {
    expect(assignSlots([it_(ROPE), it_(RING), it_(BOOTS)])).toEqual([null, '随身', '脚部']);
  });

  it('自定义槽：东西可以放进去；槽删了就回背包', () => {
    expect(assignSlots([it_(RING, { slot: '戒指左' })], ['戒指左'])).toEqual(['戒指左']);
    expect(assignSlots([it_(ROPE, { slot: '腰带' })], [])).toEqual([null]);
    expect(slotsFor(CHAIN, '链甲', ['戒指左'])).toEqual(['身体']);
  });

  it('equipped: false 的就在背包，不管写没写槽', () => {
    expect(assignSlots([{ name: '长剑', equipped: false, slot: '右手', _ent: LONGSWORD }])).toEqual([null]);
  });
});

const FIXTURES = JSON.parse(readFileSync('tests/fixtures/chars.json', 'utf8')) as Array<{ id: string; char: CharData }>;

describe.skipIf(!hasLocalData())('人物卡：手上的武器', () => {
  let env: SheetEnv;
  beforeAll(async () => {
    env = await createNodeEnv();
    await env.store.ensureMany(['races', 'backgrounds', 'feats', 'spellsXphb', 'spellsSources', 'classIndex', 'optionalfeatures']);
  });

  it('背包里的武器也列进攻击（攻击时能顺手拔），但标 held: false；手上的排前面', async () => {
    const c = structuredClone(FIXTURES.find((f) => f.id === 'fighter4-hprolls')!.char);
    c.equipment = [{ name: '长弓', qty: 1, equipped: false }, { name: '长剑', qty: 1, equipped: true }, { name: '盾牌', qty: 1, equipped: true }] as Json[];
    const s = (await env.compute(c)) as Json;
    const rows = (s.attacks as Json[]).map((a) => [a.name, a.held]);
    expect(rows).toEqual([['长剑', true], ['长弓', false]]);
    expect(c._resolved?.equipment.map((e: Json) => e.slot)).toEqual([null, '右手', '左手']);
  });

  it('起始装备没写槽的匕首 / 长棍也能拿上手（以前名单里漏了）', async () => {
    const c = structuredClone(FIXTURES.find((f) => f.id === 'fighter4-hprolls')!.char);
    c.equipment = [{ name: '长棍', qty: 1, equipped: true }, { name: '匕首', qty: 2, equipped: true }, { name: '麻绳', qty: 1, equipped: true }] as Json[];
    const s = (await env.compute(c)) as Json;
    expect((s.attacks as Json[]).filter((a) => a.held).map((a) => a.name)).toEqual(['长棍', '匕首']);
    expect(c._resolved?.equipment.map((e: Json) => e.slot)).toEqual(['右手', '左手', null]);
  });
});
