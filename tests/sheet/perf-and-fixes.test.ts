// 静态人物卡与前端加载/日志/存储的缺陷修复与性能优化单元测试
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  blankCharacter,
  CalcCtx,
  createRules,
  DataStore,
  SheetEnv,
  Source,
  type CharData,
  type DataProvider,
  type Json,
} from '../../src/sheet';
import { containsHiddenId } from '../../app/pages/combat/Log';

function makeProvider(files: Record<string, unknown>, delayMs = 0): DataProvider {
  return {
    async load(path: string) {
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      if (!(path in files)) throw new Error('missing ' + path);
      return files[path];
    },
  };
}

function makeEnv(files: Record<string, unknown> = {}, delayMs = 0): SheetEnv {
  return new SheetEnv({
    provider: makeProvider({
      '/data/class/index.json': {},
      '/data/races.json': { race: [] },
      '/data/backgrounds.json': { background: [] },
      '/data/feats.json': { feat: [] },
      '/data/items-base.json': { baseitem: [], itemProperty: [], itemMastery: [] },
      '/data/items.json': { item: [] },
      '/data/languages.json': { language: [] },
      '/data/conditionsdiseases.json': { condition: [] },
      '/data/actions.json': { action: [] },
      '/data/optionalfeatures.json': { optionalfeature: [] },
      ...files,
    }, delayMs),
    builtinAbilities: {},
    abilities: {},
  });
}

describe('pipeline: abilityMod 精确累加与 needsUse 缓存', () => {
  it('abilityMod 指定单一属性时只加该属性一次，不双算也不串到其他属性', () => {
    const env = makeEnv();
    const rules = createRules();
    const char = blankCharacter();
    char.abilities = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };
    const ctx = new CalcCtx(char, env);
    ctx.addEffect({ kind: 'abilityMod', ability: 'str', value: 2 });
    rules.run(ctx, () => {});
    expect(ctx.out['mod:str']).toBe(2);
    expect(ctx.out['mod:dex']).toBe(0);
    expect(ctx.out['mod:con']).toBe(0);
    expect(ctx.out['mod:int']).toBe(0);
    expect(ctx.out['mod:wis']).toBe(0);
    expect(ctx.out['mod:cha']).toBe(0);
  });

  it('abilityMod 未指定属性或为 * 时对全部 6 项属性各加一次，与单项叠加正确', () => {
    const env = makeEnv();
    const rules = createRules();
    const char = blankCharacter();
    char.abilities = { str: 12, dex: 14, con: 10, int: 10, wis: 10, cha: 10 };
    const ctx = new CalcCtx(char, env);
    ctx.addEffect({ kind: 'abilityMod', ability: 'dex', value: 3 });
    ctx.addEffect({ kind: 'abilityMod', value: 1 });
    ctx.addEffect({ kind: 'abilityMod', ability: '*', value: 1 });
    rules.run(ctx, () => {});
    expect(ctx.out['mod:str']).toBe(1 + 2);
    expect(ctx.out['mod:dex']).toBe(2 + 3 + 2);
    expect(ctx.out['mod:con']).toBe(0 + 2);
    expect(ctx.out['mod:int']).toBe(0 + 2);
    expect(ctx.out['mod:wis']).toBe(0 + 2);
    expect(ctx.out['mod:cha']).toBe(0 + 2);
  });

  it('itemsActive 的 needsUse 按装备实体 WeakMap 缓存，重复计算不再调用 JSON.stringify', () => {
    const env = makeEnv();
    const rules = createRules();
    const passiveBoot = { name: '常驻靴', type: 'W', entries: ['穿着时你的速度始终提升。'], modifySpeed: { static: { fly: 40 } } };
    const activeBoot = { name: '充能靴', type: 'W', entries: ['消耗1次充能以获得飞行速度。'], modifySpeed: { static: { fly: 60 } } };
    const makeChar = (): CharData => {
      const c = blankCharacter();
      c._resolved = {
        equipment: [
          { name: '常驻靴', equipped: true, _ent: passiveBoot },
          { name: '充能靴', equipped: true, _ent: activeBoot },
        ],
        classes: [],
        feats: [],
      };
      return c;
    };

    const ctx1 = new CalcCtx(makeChar(), env);
    rules.run(ctx1, () => {});
    expect(ctx1.out.moveSpeeds).toEqual({ fly: 40 });

    const spy = vi.spyOn(JSON, 'stringify');
    try {
      const ctx2 = new CalcCtx(makeChar(), env);
      rules.run(ctx2, () => {});
      expect(ctx2.out.moveSpeeds).toEqual({ fly: 40 });
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('DataStore: 懒加载按名索引与派生视图缓存', () => {
  afterEach(() => {
    Source.extra.clear();
    Source.covered.clear();
    Source.names.clear();
  });

  it('按名索引支持 2024 优先与普通回退，且在数据加载/替换后自动更新', () => {
    const store = new DataStore(makeProvider({}));
    expect(store.findItem('长剑')).toBeNull();

    store.data.itemsBase = {
      baseitem: [
        { name: '长剑', source: 'PHB', weapon: true },
        { name: '长剑', source: 'XPHB', weapon: true, edition: 'one' },
        { name: '旧火枪', source: 'DMG', weapon: true },
      ],
    };
    store.data.items = {
      item: [
        { name: '火舌剑', source: 'DMG' },
        { name: '火舌剑', source: 'XDMG' },
      ],
    };
    store.data.races = {
      race: [
        { name: '精灵', source: 'PHB' },
        { name: '精灵', source: 'XPHB' },
        { name: '科拉瓦', source: 'EFA' },
      ],
    };
    store.data.backgrounds = { background: [{ name: '侍僧', source: 'XPHB' }] };
    store.data.feats = { feat: [{ name: '警觉', source: 'XPHB' }] };

    expect(store.findItem('长剑')?.source).toBe('XPHB');
    expect(store.findItem('旧火枪')?.source).toBe('DMG');
    expect(store.findItem('火舌剑')?.source).toBe('XDMG');
    expect(store.findRace('精灵')?.source).toBe('XPHB');
    expect(store.findBackground('侍僧')?.source).toBe('XPHB');
    expect(store.findFeat('警觉')?.source).toBe('XPHB');

    Source.names.set('EFA:科拉瓦', '半精灵');
    expect(store.labelOfName('科拉瓦')).toBe('半精灵');
    expect(store.labelOfName('不存在')).toBe('不存在');
  });

  it('派生 getter 返回缓存引用，invalidateDerived / brew 变更后正确重建', () => {
    const store = new DataStore(makeProvider({}));
    store.data.races = { race: [{ name: '精灵', source: 'XPHB' }, { name: '战俑', source: 'EFA' }] };
    store.data.backgrounds = { background: [{ name: '侍僧', source: 'XPHB' }] };
    store.data.feats = { feat: [{ name: '警觉', source: 'XPHB' }] };
    store.data.itemsBase = {
      baseitem: [
        { name: '长剑', source: 'XPHB', weapon: true },
        { name: '板甲', source: 'XPHB', armor: true },
        { name: '绳索', source: 'XPHB' },
      ],
    };
    store.data.spellsXphb = { spell: [{ name: '火球术', source: 'XPHB', level: 3 }] };
    store.bookSpells.set('XGE', [{ name: '心灵尖刺', source: 'XGE', level: 2 }]);

    expect(store.races2024).toBe(store.races2024);
    expect(store.backgrounds2024).toBe(store.backgrounds2024);
    expect(store.feats2024).toBe(store.feats2024);
    expect(store.weapons2024).toBe(store.weapons2024);
    expect(store.armors2024).toBe(store.armors2024);
    expect(store.gear2024).toBe(store.gear2024);
    expect(store.spellsAll).toBe(store.spellsAll);

    // spellByName：优先 spellsAll，其次回退已加载书
    expect(store.spellByName('火球术')?.source).toBe('XPHB');
    expect(store.spellByName('心灵尖刺')?.source).toBe('XGE');

    // 启用额外书并失效缓存后，新内容立即可见
    const oldRaces = store.races2024;
    Source.extra.add('EFA');
    store.invalidateDerived();
    expect(store.races2024).not.toBe(oldRaces);
    expect(store.races2024.map((r) => r.name)).toContain('战俑');

    // brew 替换自动失效缓存
    store.brew = [{ subclass: [], subclassFeature: [], spell: [{ name: '星屑飞弹', source: 'HB-1', level: 1 }] }];
    expect(store.spellByName('星屑飞弹')?.source).toBe('HB-1');
  });
});

describe('SheetEnv.compute: 并发异步串行队列防竞态', () => {
  afterEach(() => {
    Source.extra.clear();
    Source.covered.clear();
    Source.names.clear();
  });

  it('并发计算不同战役的两张卡时，Source 与 store.brew 不会在 await 期间互相篡改', async () => {
    const env = makeEnv({
      '/data/races.json': {
        race: [
          { name: '精灵', source: 'XPHB' },
          { name: '战俑', source: 'EFA' },
        ],
      },
      '/data/spells/index.json': { XGE: 'spells-xge.json', TCE: 'spells-tce.json' },
      '/data/spells/spells-xge.json': { spell: [{ name: '心灵尖刺', source: 'XGE', level: 2 }] },
      '/data/spells/spells-tce.json': { spell: [{ name: '心灵鞭笞', source: 'TCE', level: 2 }] },
    }, 20);
    await env.init();

    const observed: Record<string, { extra: string[]; brew: string[] }> = {};
    env.charHooks.push((c) => {
      observed[String(c.name)] = {
        extra: [...Source.extra],
        brew: env.store.brewSpells.map((s: Json) => String(s.name)),
      };
    });

    env.campaignOf = (c) => {
      if (c.name === 'A') {
        return {
          sources: ['XGE'],
          homerules: [{ id: 'hr-aaa001', name: 'A团', text: '', mods: [{ kind: 'ac', bonus: 2 }] }],
          brew: [{ subclass: [], subclassFeature: [], spell: [{ name: 'A法术', source: 'HB-A', level: 1 }] }],
        };
      }
      return {
        sources: ['TCE'],
        homerules: [{ id: 'hr-bbb001', name: 'B团', text: '', mods: [{ kind: 'ac', bonus: 5 }] }],
        brew: [{ subclass: [], subclassFeature: [], spell: [{ name: 'B法术', source: 'HB-B', level: 1 }] }],
      };
    };

    const charA = { ...blankCharacter(), name: 'A', race: '精灵' };
    const charB = { ...blankCharacter(), name: 'B', race: '精灵' };
    const [sheetA, sheetB] = await Promise.all([env.compute(charA), env.compute(charB)]);

    expect(observed.A).toEqual({ extra: ['XGE'], brew: ['A法术'] });
    expect(observed.B).toEqual({ extra: ['TCE'], brew: ['B法术'] });
    expect(sheetA.ac).toBe(12);
    expect(sheetB.ac).toBe(15);
  });

  it('单次 compute 抛错不会阻塞后续串行队列任务', async () => {
    const env = makeEnv();
    await env.init();
    env.campaignOf = (c) => {
      if (c.name === 'boom') throw new Error('boom');
      return null;
    };
    const bad = { ...blankCharacter(), name: 'boom' };
    const good = { ...blankCharacter(), name: 'ok' };
    const p1 = env.compute(bad);
    const p2 = env.compute(good);
    await expect(p1).rejects.toThrow('boom');
    const sheet = await p2;
    expect(sheet.ac).toBe(10);
  });
});

describe('Log: containsHiddenId 轻量递归检测', () => {
  it('命中嵌套对象字符串值、数组元素与对象键，不误判子串与无关对象', () => {
    const hidden = new Set(['m-1', 'm-2']);
    expect(containsHiddenId({ type: 'useAction', actor: 'pc-1', targets: ['m-1'] }, hidden)).toBe(true);
    expect(containsHiddenId({ combatant: { id: 'm-2', name: '地精' } }, hidden)).toBe(true);
    expect(containsHiddenId({ positions: { 'm-1': { x: 2, y: 3 } } }, hidden)).toBe(true);
    expect(containsHiddenId({ actor: 'm-10', note: 'hello m-1 world' }, hidden)).toBe(false);
    expect(containsHiddenId(null, hidden)).toBe(false);
    expect(containsHiddenId({ actor: 'm-1' }, new Set())).toBe(false);
  });
});

describe('app/lib/store: 轻偏好与重数据分离写入及去抖', () => {
  it('切换轻偏好不触发 cards 序列化，编辑卡片去抖写入并支持立即 flush', async () => {
    const bag = new Map<string, string>();
    const setItem = vi.fn((k: string, v: string) => { bag.set(k, v); });
    const mockStorage = {
      getItem: (k: string) => bag.get(k) ?? null,
      setItem,
      removeItem: (k: string) => { bag.delete(k); },
    };
    const mockDoc = { documentElement: { dataset: {} as Record<string, string> } };
    vi.stubGlobal('localStorage', mockStorage);
    vi.stubGlobal('document', mockDoc);
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    try {
      vi.resetModules();
      const mod = await import('../../app/lib/store');
      setItem.mockClear();

      mod.actions.setTheme('dark');
      mod.actions.setPalette('codex');
      mod.actions.setWidth('wide');
      mod.actions.setTermDelay(700);
      mod.actions.setHotLabels(false);

      const keys = setItem.mock.calls.map(([k]) => k);
      expect(keys).toEqual([
        'dnd2024-engine:theme',
        'dnd2024-engine:palette',
        'dnd2024-engine:width',
        'dnd2024-engine:term-delay',
        'dnd2024-engine:hot-labels',
      ]);
      expect(keys).not.toContain('dnd2024-engine:v1');

      // 创建并连续更新卡片：同步阶段不应立即写 v1，flush 后只落盘一次
      setItem.mockClear();
      const id = mod.actions.create({ name: '测试角色' });
      mod.actions.update(id, (c) => { c.name = '改名一次'; });
      mod.actions.update(id, (c) => { c.name = '改名两次'; });
      expect(setItem).not.toHaveBeenCalled();

      mod.flushStorePersist();
      expect(setItem).toHaveBeenCalledTimes(1);
      expect(setItem.mock.calls[0][0]).toBe('dnd2024-engine:v1');
      const saved = JSON.parse(bag.get('dnd2024-engine:v1') || '{}');
      expect(saved.cards[id].char.name).toBe('改名两次');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
