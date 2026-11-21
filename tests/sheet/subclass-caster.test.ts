// 子职施法（奥法骑士、诡术师）：职业本身没有施法，1/3 施法写在子职上
// 单职业按子职自己的施法表给法术位；多职业按 1/3 向下取整算施法者等级；戏法 / 准备数按该职业等级取
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createNodeEnv } from '../../src/sheet/node-env';
import { hasLocalData } from '../../src/sheet/node-provider';
import type { CharData, Json, SheetEnv } from '../../src/sheet';

const FIXTURES = JSON.parse(readFileSync('tests/fixtures/chars.json', 'utf8')) as Array<{ id: string; char: CharData }>;

describe.skipIf(!hasLocalData())('子职施法', () => {
  let env: SheetEnv;
  beforeAll(async () => {
    env = await createNodeEnv();
    await env.store.ensureMany(['races', 'backgrounds', 'feats', 'spellsXphb', 'spellsSources', 'classIndex', 'optionalfeatures']);
  });
  const spellOf = async (classes: Array<[string, number, string]>) => {
    const c = structuredClone(FIXTURES.find((f) => f.id === 'fighter4-hprolls')!.char);
    c.classes = classes.map(([name, level, subclass]) => ({ name, level, subclass }) as Json);
    return ((await env.compute(c)) as Json).spell as Json;
  };

  it('奥法骑士 3 级：2 个一环位、2 戏法、准备 3、智力施法、法师列表', async () => {
    const sp = await spellOf([['战士', 3, '奥法骑士']]);
    expect(sp.slots.slice(0, 2)).toEqual([2, 0]);
    expect(sp.cantripsKnown).toBe(2);
    expect(sp.preparedMax).toBe(3);
    expect(sp.ability).toBe('int');
    expect(sp.casters[0].list).toBe('法师');
  });

  it('奥法骑士 7 级用自己的表（4/2），不是多职业表', async () => {
    const sp = await spellOf([['战士', 7, '奥法骑士']]);
    expect(sp.slots.slice(0, 3)).toEqual([4, 2, 0]);
  });

  it('2 级还没选子职：没有施法', async () => {
    const sp = await spellOf([['战士', 2, '奥法骑士']]);
    expect(sp.casters.length).toBe(0);
    expect(sp.slots).toBeNull();
  });

  it('诡术师同理', async () => {
    const sp = await spellOf([['游荡者', 3, '诡术师']]);
    expect(sp.slots[0]).toBe(2);
    expect(sp.ability).toBe('int');
  });

  it('多职业：奥法骑士 6 + 法师 2 → 施法者等级 4；法师准备数按法师 2 级', async () => {
    const sp = await spellOf([['战士', 6, '奥法骑士'], ['法师', 2, '']]);
    expect(sp.casterLevels).toBe(4);
    expect(sp.slots.slice(0, 3)).toEqual([4, 3, 0]);
    expect(sp.casters.find((k: Json) => k.name === '法师').prepared).toBe(5);
  });
});
