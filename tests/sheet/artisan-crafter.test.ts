/**
 * 背景「工匠」（Artisan）和起源专长「工匠」（Crafter）中文同名、同来源 —— 以前两条共用 `XPHB:工匠`，
 * 被并成了一条，背景和专长各算一遍：凭空多一项叫「工匠工具」的熟练，「选 1 种」「选 3 种」各出现两次。
 * 现在背景那条写在 `XPHB:background:工匠`，专长还是 `XPHB:工匠`。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CharData, SheetEnv } from '../../src/sheet';
import { createNodeEnv } from '../../src/sheet/node-env';
import { hasLocalData } from '../../src/sheet/node-provider';

const chars = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', 'fixtures', 'chars.json'), 'utf8')) as Array<{ id: string; char: CharData }>;
const fixture = (id: string) => structuredClone(chars.find((c) => c.id === id)!.char);
type Pending = { key: string; count?: number; candidates?: string[]; pool?: string };

describe.skipIf(!hasLocalData())('背景「工匠」和专长「工匠」各算各的', () => {
  let env: SheetEnv;
  beforeAll(async () => { env = await createNodeEnv(); });

  it('背景只让选 1 种工匠工具，专长让从快速制作表的 8 种里选 3 种，各出现一次', async () => {
    const c = fixture('fighter5-plate');
    c.background = '工匠';
    c.feats = ['工匠'];
    const sheet = await env.compute(c);
    const mine = (sheet._pending as Pending[]).filter((p) => p.key.startsWith('XPHB:工匠#'));
    expect(mine.map((p) => p.key).sort()).toEqual(['XPHB:工匠#artisan-tools', 'XPHB:工匠#bg-tool']);
    const bg = mine.find((p) => p.key.endsWith('#bg-tool'))!;
    expect(bg).toMatchObject({ count: 1, pool: 'artisan' });
    const feat = mine.find((p) => p.key.endsWith('#artisan-tools'))!;
    expect(feat.count).toBe(3);
    expect(feat.candidates).toHaveLength(8);
    expect(feat.candidates).toContain('铁匠工具');
    expect(feat.candidates).not.toContain('炼金工具');
    // 没有一项就叫「工匠工具」的熟练
    expect([...sheet._derived.tools]).not.toContain('工匠工具');
  });

  it('选好之后熟练进卡', async () => {
    const c = fixture('fighter5-plate');
    c.background = '工匠';
    c.feats = ['工匠'];
    c.decisions ={ ...c.decisions, 'XPHB:工匠#bg-tool': ['炼金工具'], 'XPHB:工匠#artisan-tools': ['铁匠工具', '木匠工具', '修补工具'] };
    const sheet = await env.compute(c);
    for (const t of ['炼金工具', '铁匠工具', '木匠工具', '修补工具']) expect([...sheet._derived.tools]).toContain(t);
    expect((sheet._pending as Array<Pending & { decided: boolean }>).filter((p) => p.key.startsWith('XPHB:工匠#')).every((p) => p.decided)).toBe(true);
  });

  it('只拿专长（别的背景）不带出背景那条', async () => {
    const c = fixture('fighter5-plate');
    c.feats = ['工匠'];
    const sheet = await env.compute(c);
    const mine = (sheet._pending as Pending[]).filter((p) => p.key.startsWith('XPHB:工匠#'));
    expect(mine.map((p) => p.key)).toEqual(['XPHB:工匠#artisan-tools']);
  });
});
