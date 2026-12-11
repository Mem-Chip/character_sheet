// 我的资料库（账户级家规）：卡面的第 3 层，不在战役里也生效；它带的来源书也放行
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { classSpells, type CharData, type HomeRuleEntry, type Json, type SheetEnv } from '../../src/sheet';
import { createNodeEnv } from '../../src/sheet/node-env';
import { hasLocalData } from '../../src/sheet/node-provider';
import { homeRuleOf, homeRulesFor, modeOf, type LibraryItem } from '../../src/library';
import { viewFromSheet } from '../../src/bridge/from-sheet';

const chars = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', 'fixtures', 'chars.json'), 'utf8')) as Array<{ id: string; char: CharData }>;
const fighter = () => structuredClone(chars.find((c) => c.id === 'fighter5-plate')!.char);
const hr = (id: string, over: Partial<HomeRuleEntry> = {}): HomeRuleEntry => ({ id, name: id, text: '', mods: [], ...over });

describe.skipIf(!hasLocalData())('我的资料库接进卡面', () => {
  let env: SheetEnv;
  beforeAll(async () => { env = await createNodeEnv(); await env.store.ensureMany(['spellsXphb', 'spellsSources']); });
  afterEach(() => {
    env.homelib.user = () => [];
    env.userSources = () => [];
    env.campaignOf = () => null;
  });

  it('不在战役里也生效，而且真的算进卡里（AC +1）', async () => {
    const before = await env.compute(fighter());
    env.homelib.user = () => [hr('hr-u00001', { mods: [{ kind: 'ac', bonus: 1 }] })];
    const after = await env.compute(fighter());
    expect(after.ac).toBe(before.ac + 1);
  });

  it('「选了才生效」的条目要卡上勾了才算', async () => {
    const c = fighter();
    env.homelib.user = () => [hr('hr-u00002', { pickable: true })];
    await env.compute(c);
    expect(env.abilities.collectSources(c).map((s) => s.name)).not.toContain('hr-u00002');
    c.hrPicked = ['hr-u00002'];
    await env.compute(c);
    expect(env.abilities.collectSources(c).map((s) => s.name)).toContain('hr-u00002');
  });

  it('层序：全服 → 本团 → 我的库 → 本卡，同 id 靠后的赢', async () => {
    const c = fighter();
    env.campaignOf = () => ({ sources: [], homerules: [hr('hr-u00003', { name: '团的版本' })] });
    env.homelib.user = () => [hr('hr-u00003', { name: '我的版本' })];
    await env.compute(c);
    let list = env.abilities.homelibAll(c);
    expect(list.map((x) => x._scope)).toEqual(['user']);
    expect(list[0].name).toBe('我的版本');

    c.homerules = [hr('hr-u00003', { name: '卡上的版本' })];
    await env.compute(c);
    list = env.abilities.homelibAll(c);
    expect(list.map((x) => x._scope)).toEqual(['card']);
    expect(list[0].name).toBe('卡上的版本');
  });

  it('我库里覆盖的那一条法术能用（但不会因此放开整本书）', async () => {
    const xge: Json[] = ((await env.store.provider.load('/data/spells/spells-xge.json')) as Json).spell;
    const only = xge.filter((s) => !(s.reprintedAs || []).length).map((s) => s.name);
    const names = () => new Set(classSpells(env, '法师').map((s) => s.name));

    await env.useCampaign(null);
    expect(only.some((n) => names().has(n))).toBe(false);

    // 只放行我库里那一条（法术文件名仍然要装，但书不算「启用」）
    env.userSources = () => ['XGE'];
    env.userCovered = () => [`XGE:spell:${only[0]}`];
    await env.useCampaign(null);
    expect(names(), '覆盖的那一条能选').toContain(only[0]);
    expect(only.filter((n) => names().has(n)).length, '同书的其它法术不该跟着放出来').toBe(1);
  });
  it('只写了战斗数据的新内容：勾上就上卡，战斗数据里的次数池进人物卡、也进战斗', async () => {
    const part = {
      id: 'hr-cb0001', key: 'HR:hr-cb0001', name: '怒焰一击',
      combat: { entry: {
        resources: [{ id: '怒焰', formula: 'pb', recovery: 'long' }],
        actions: [{ id: 'hit', name: '怒焰一击', cost: [{ economy: 'bonus' }, { resource: '怒焰' }], root: [] }],
      } },
    };
    const item: LibraryItem = { id: 'it-cb0001', kind: 'feat', name: '怒焰一击', text: '', parts: [part], by: 'test', reviewed: false };
    const entry = homeRuleOf(part, item);
    expect(entry, '没有卡面数据也要出一条').not.toBeNull();
    expect(entry!.pickable, '按「选了才生效」处理').toBe(true);

    const c = fighter();
    env.homelib.user = () => [entry!];
    c.hrPicked = ['hr-cb0001'];
    const sheet = await env.compute(c);
    const pool = (sheet._resources as Json[]).find((r) => r.name === '怒焰');
    expect(pool?.max, '人物卡上有这个次数池（熟练加值 3）').toBe(3);
    const v = viewFromSheet(env, c, sheet);
    expect(v.sources).toContain('HR:hr-cb0001');
    expect(v.resources['怒焰']).toBe(3);
  });

  it('覆盖官方的、只写了战斗数据的一条仍然不进卡面（不顶掉官方卡面数据）', () => {
    const part = { id: 'hr-cb0002', key: 'XPHB:野蛮人:狂暴:1', combat: { entry: { resources: [{ id: '狂暴', formula: '9', recovery: 'long' }] } } };
    expect(homeRuleOf(part, { id: 'it-cb0002', kind: 'classFeature', name: '狂暴', text: '', parts: [part], by: 'test', reviewed: false })).toBeNull();
  });

  // 新建时选的「新资源 / 覆盖规则」决定怎么生效
  const item = (over: Partial<LibraryItem>): LibraryItem => ({ id: 'hr-md0001', kind: 'feat', name: '测试', text: '', parts: [], by: 'hand', reviewed: true, ...over });
  const acPart = (id: string) => ({ id, key: `HR:${id}`, sheet: { mods: [{ kind: 'ac', bonus: 1 }] } });

  it('新资源：放进战役也要卡上勾了才生效', async () => {
    const it0 = item({ mode: 'new', parts: [acPart('hr-md0002')] });
    const c = fighter();
    const before = (await env.compute(fighter())).ac;
    env.campaignOf = () => ({ sources: [], homerules: homeRulesFor([it0]) });
    expect((await env.compute(c)).ac, '没勾：不加').toBe(before);
    c.hrPicked = ['hr-md0002'];
    expect((await env.compute(c)).ac, '勾了：AC +1').toBe(before + 1);
  });

  it('覆盖规则里的家规：放进战役对每张卡生效，只写战斗数据的也上卡', async () => {
    const combatOnly = { id: 'hr-md0004', key: 'HR:hr-md0004', name: '团队反应', combat: { entry: { actions: [{ id: 'r', name: '团队反应', root: [] }] } } };
    const it0 = item({ mode: 'rule', kind: 'homerule', parts: [acPart('hr-md0003'), combatOnly] });
    const before = (await env.compute(fighter())).ac;
    env.campaignOf = () => ({ sources: [], homerules: homeRulesFor([it0]) });
    const c = fighter();
    const sheet = await env.compute(c);
    expect(sheet.ac, '不用勾').toBe(before + 1);
    expect(viewFromSheet(env, c, sheet).sources, '只有战斗数据的家规也进了战斗').toContain('HR:hr-md0004');
  });

  it('自制种族：卡上选了这个种族就生效，不用另外勾', async () => {
    const it0 = item({ mode: 'new', kind: 'race', name: '锈族', parts: [acPart('hr-md0005')] });
    env.campaignOf = () => ({ sources: [], homerules: homeRulesFor([it0]) });
    const c = fighter();
    const before = (await env.compute(c)).ac;
    c.race = '锈族';
    const sheet = await env.compute(c);
    expect(sheet.ac).toBe(before + 1);
    expect((c._resolved as Json).race?.name).toBe('锈族');
  });

  it('老数据没有 mode：按内容推断', () => {
    expect(modeOf(item({ parts: [{ id: 'hr-md0006', key: 'XPHB:野蛮人:狂暴:1' }] }))).toBe('rule');
    expect(modeOf(item({ parts: [{ id: 'hr-md0007', key: 'HR:hr-md0007', pickable: true }] }))).toBe('new');
    expect(modeOf(item({ parts: [{ id: 'hr-md0008', key: 'HR:hr-md0008' }] }))).toBe('rule');
  });
});
