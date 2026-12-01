/**
 * 卡面上的数叠上身上的效应（CARD-LIVE.md §五）：和战斗页同一个算法（临时遭遇里的 effectiveView）。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { withEffectNumbers } from '../../app/lib/effect-numbers';
import type { Engine } from '../../app/lib/engine';
import { RuleBook } from '../../src/combat';
import { blankCharacter, type CharData, type SheetEnv } from '../../src/sheet';
import { createNodeEnv } from '../../src/sheet/node-env';
import { hasLocalData } from '../../src/sheet/node-provider';
import { FILES } from '../combat/helpers';

const chars = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', 'fixtures', 'chars.json'), 'utf8')) as Array<{ id: string; char: object }>;
const fixture = (id: string): CharData => ({ ...blankCharacter(), ...structuredClone(chars.find((c) => c.id === id)!.char) });
const effect = (name: string, inline: object, extra: object = {}) => ({
  id: name, key: `manual#${name}`, name, inline, duration: { hours: 8 }, timing: { tickOf: null, ticks: 0, untilCount: 0 },
  link: null, snap: {}, stackKey: name, potency: 0, suppressed: false, state: {}, tags: [], origin: { kind: 'manual', ref: 'manual' }, appliedSeq: 0, source: 'self', ...extra,
});

describe.skipIf(!hasLocalData())('卡面叠效应', () => {
  let env: SheetEnv;
  let engine: Engine;
  beforeAll(async () => { env = await createNodeEnv(); engine = { env, rules: new RuleBook(FILES) } as unknown as Engine; });

  it('没有效应：原样返回', async () => {
    const char = fixture('fighter5-plate');
    const sheet = await env.compute(char);
    expect(withEffectNumbers(engine, char, sheet)).toBe(sheet);
  });

  it('AC、速度、生命值上限换成叠了效应之后的，_fx 记着原来的', async () => {
    const char = fixture('fighter5-plate');
    char.effects = [effect('护甲加持', { statics: [{ kind: 'ac', bonus: 2 }, { kind: 'speed', bonus: 10 }, { kind: 'hpMax', bonus: 5 }] })];
    const sheet = await env.compute(char);
    const out = withEffectNumbers(engine, char, sheet);
    expect(out.ac).toBe(sheet.ac + 2);
    expect(out.speed).toBe(sheet.speed + 10);
    expect(out.hpMax).toBe(sheet.hpMax + 5);
    expect(out._fx.ac).toEqual([sheet.ac, sheet.ac + 2]);
    expect(out._fx.names).toEqual(['护甲加持']);
    expect(sheet.ac).not.toBe(out.ac);   // 原来的 sheet 没被改
  });
});
