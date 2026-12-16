import { Source } from './source';

/**
 * 数据仓库（移植自原项目 core/store.js 的 Store 部分 + core/data.js 的 Search.classData）。
 *
 * 原项目的取数（ETag 协商缓存、IndexedDB、整包暖启动）是浏览器的事，这里抽成一个提供者接口：
 * 浏览器里用 fetch + 缓存实现，Node / 测试里从本地目录读（node-provider.ts）。
 */
export interface DataProvider {
  /** 按站点路径取 JSON（`/data/races.json`）。取不到就抛错 */
  load(path: string): Promise<unknown>;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Json = any;

/** 自制书（资料库里 5etools 格式的数据，见 src/library/brew.ts）：子职 + 子职特性，和 / 或新法术 */
export interface BrewData { subclass: Json[]; subclassFeature: Json[]; spell?: Json[] }

/** 懒加载按名索引的类别 */
type IndexedKind = 'itemsBase' | 'items' | 'races' | 'backgrounds' | 'feats';

interface NameIndex {
  src: Json[] | undefined;
  byName: Map<string, Json[]>;
}

export class DataStore {
  /** 已装载的数据，键见 Source.FILES */
  readonly data: Record<string, Json> = {};
  /** 物品属性缩写 → 中文（`2H` → 双手） */
  props: Record<string, string> = {};
  /** 武器精通：名字 → 条目 */
  masteries: Record<string, Json> = {};
  private readonly classFiles = new Map<string, Promise<Json>>();
  /** 战役启用的书的法术（来源 → 法术列表；spells/index.json 里没有这本书 = 空） */
  readonly bookSpells = new Map<string, Json[]>();
  /** 自制书（资料库里 5etools 格式的子职 / 法术）：子职在 classData 返回时合进对应职业的文件，法术并进 spellsAll；每次算卡前由 useCampaign 换掉 */
  private _brew: BrewData[] = [];
  get brew(): BrewData[] { return this._brew; }
  set brew(v: BrewData[]) { this._brew = v; this.invalidateDerived(); }
  private readonly pending = new Map<string, Promise<Json>>();

  /** 懒加载按名索引（按底层数组引用自动失效与重建） */
  private readonly nameIndexes: Record<IndexedKind, NameIndex> = {
    itemsBase: { src: undefined, byName: new Map() },
    items: { src: undefined, byName: new Map() },
    races: { src: undefined, byName: new Map() },
    backgrounds: { src: undefined, byName: new Map() },
    feats: { src: undefined, byName: new Map() },
  };

  /** 派生视图轻量缓存（由 invalidateDerived() 及底层数组变更时失效） */
  private _spellsAll: Json[] | null = null;
  private _spellMap: Map<string, Json> | null = null;
  private _races2024: { src: Json[] | undefined; list: Json[] } | null = null;
  private _backgrounds2024: { src: Json[] | undefined; list: Json[] } | null = null;
  private _feats2024: { src: Json[] | undefined; list: Json[] } | null = null;
  private _weapons2024: { src: Json[] | undefined; list: Json[] } | null = null;
  private _armors2024: { src: Json[] | undefined; list: Json[] } | null = null;
  private _gear2024: { src: Json[] | undefined; list: Json[] } | null = null;

  /** 失效所有派生缓存（在 useCampaign / loadBookSpells / bootstrap / ensure 变化时调用） */
  invalidateDerived(): void {
    this._spellsAll = null;
    this._spellMap = null;
    this._races2024 = null;
    this._backgrounds2024 = null;
    this._feats2024 = null;
    this._weapons2024 = null;
    this._armors2024 = null;
    this._gear2024 = null;
  }

  private listOf(kind: IndexedKind): Json[] | undefined {
    switch (kind) {
      case 'itemsBase': return this.data.itemsBase?.baseitem;
      case 'items': return this.data.items?.item;
      case 'races': return this.data.races?.race;
      case 'backgrounds': return this.data.backgrounds?.background;
      case 'feats': return this.data.feats?.feat;
    }
  }

  /** 获取某个数据源的懒加载按名索引（若数据源刚加载或被替换则自动重建） */
  private nameIndex(kind: IndexedKind): Map<string, Json[]> {
    const list = this.listOf(kind);
    const slot = this.nameIndexes[kind];
    if (slot.src !== list) {
      slot.src = list;
      const map = new Map<string, Json[]>();
      if (Array.isArray(list)) {
        for (const item of list) {
          const nm = item?.name;
          if (typeof nm !== 'string' || !nm) continue;
          let bucket = map.get(nm);
          if (!bucket) { bucket = []; map.set(nm, bucket); }
          bucket.push(item);
        }
      }
      slot.byName = map;
    }
    return slot.byName;
  }

  /** 按名 O(1) 查找实体：支持仅认 2024（only2024）或 2024 优先并回退到普通条目（prefer2024） */
  findByName(kind: IndexedKind, name: string, opts?: { prefer2024?: boolean; only2024?: boolean }): Json | null {
    if (!name) return null;
    const bucket = this.nameIndex(kind).get(name);
    if (!bucket || !bucket.length) return null;
    if (opts?.only2024) return bucket.find((x) => Source.is2024(x)) ?? null;
    if (opts?.prefer2024) return bucket.find((x) => Source.is2024(x)) ?? bucket[0];
    return bucket[0];
  }

  findRace(name: string): Json | null { return this.findByName('races', name, { only2024: true }); }
  findBackground(name: string): Json | null { return this.findByName('backgrounds', name, { only2024: true }); }
  findFeat(name: string): Json | null { return this.findByName('feats', name, { only2024: true }); }
  findBaseItem(name: string): Json | null { return this.findByName('itemsBase', name, { prefer2024: true }); }
  findItem(name: string): Json | null {
    return this.findByName('itemsBase', name, { prefer2024: true })
      ?? this.findByName('items', name, { prefer2024: true });
  }

  static readonly CORE = ['classIndex', 'races', 'backgrounds', 'feats', 'itemsBase', 'languages', 'conditions', 'actions'];

  constructor(readonly provider: DataProvider, readonly log: (msg: string, level?: number) => void = () => {}) {}

  async ensure(key: string): Promise<Json> {
    const p = Source.FILES[key];
    if (!p) throw new Error('未知数据键 ' + key);
    if (this.data[key] !== undefined) return this.data[key];
    let job = this.pending.get(key);
    if (!job) {
      job = this.provider.load(p).then((j) => { this.data[key] = j; this.invalidateDerived(); return j; });
      this.pending.set(key, job);
      job.catch(() => this.pending.delete(key));
    }
    return job;
  }

  /** 并行装载；返回没装上的键（失败不抛，记日志） */
  async ensureMany(keys: string[]): Promise<string[]> {
    const res = await Promise.allSettled(keys.map((k) => this.ensure(k)));
    const bad: string[] = [];
    res.forEach((r, i) => {
      if (r.status === 'rejected') {
        bad.push(keys[i]);
        this.log('装载失败 ' + keys[i] + ': ' + ((r.reason as Error)?.message || r.reason), 1);
      }
    });
    return bad;
  }

  /** 建卡骨架 + 规则计算要的几份（工具/语言规则要 items.json，可选项要 optionalfeatures） */
  async bootstrap(extra: string[] = ['items', 'optionalfeatures']): Promise<string[]> {
    const bad = await this.ensureMany([...DataStore.CORE, ...extra]);
    const ib = this.data.itemsBase;
    const PROP_CN_FIX: Record<string, string> = { L: '轻型', S: '特殊' };
    this.props = {};
    for (const p of ib?.itemProperty || []) {
      const code = String(p.abbreviation).split('|')[0];
      const nm = PROP_CN_FIX[code] || (p.entries ? (p.entries[0]?.name || code) : code);
      if (!this.props[code] || p.source === 'XPHB') this.props[code] = nm;
    }
    this.masteries = {};
    for (const m of ib?.itemMastery || []) this.masteries[m.name] = m;
    this.invalidateDerived();
    return bad;
  }

  /** 职业文件（按 class/index.json 映射，结果缓存）；带上自制书里挂在这个职业上的子职 */
  async classData(slug: string): Promise<Json> {
    const file = await this.classFile(slug);
    const names = new Set(((file?.class || []) as Json[]).map((c) => c.name));
    const mine = this.brew.filter((b) => names.has(b.subclass[0]?.className));
    if (!mine.length) return file;
    // 不改缓存的那份：浅拷贝后把自制的子职、子职特性接在后面
    return {
      ...file,
      subclass: [...(file.subclass || []), ...mine.flatMap((b) => b.subclass)],
      subclassFeature: [...(file.subclassFeature || []), ...mine.flatMap((b) => b.subclassFeature)],
    };
  }

  private async classFile(slug: string): Promise<Json> {
    const idx = await this.ensure('classIndex');
    const file = idx?.[slug];
    if (!file) throw new Error('class/index.json 里没有该职业：' + slug);
    let job = this.classFiles.get(file);
    if (!job) {
      job = this.provider.load('/data/class/' + file);
      this.classFiles.set(file, job);
      job.catch(() => this.classFiles.delete(file));
    }
    return job;
  }

  /** 装上这些书的法术文件（已经装过的跳过）；返回没装上的书 */
  async loadBookSpells(sources: string[]): Promise<string[]> {
    const todo = sources.filter((s) => !this.bookSpells.has(s) && s !== 'XPHB');
    if (!todo.length) return [];
    const idx: Record<string, string> = (await this.ensure('spellsIndex').catch(() => null)) || {};
    const byUpper = new Map(Object.entries(idx).map(([k, f]) => [k.toUpperCase(), f]));
    const bad: string[] = [];
    await Promise.all(todo.map(async (src) => {
      const file = byUpper.get(src);
      if (!file) { this.bookSpells.set(src, []); return; }
      try { this.bookSpells.set(src, ((await this.provider.load('/data/spells/' + file)) as Json)?.spell || []); } catch { bad.push(src); }
    }));
    this.invalidateDerived();
    return bad;
  }

  /** 自制书里的新法术（来源 HB-<id>）：当前这张卡能用的那些（随 useCampaign 换） */
  get brewSpells(): Json[] { return this.brew.flatMap((b) => b.spell ?? []); }
  /**
   * 这个浏览器知道的所有自制法术（我的库 + 取过的战役挂载的）。只给**显示 / 查原文**用 ——
   * 战斗页可能还没算过任何一张卡（brew 是空的），也可能同时有几个人的卡。能不能选、进战斗的键看 spellsAll。
   */
  brewKnown: () => Json[] = () => [];
  /** 按名字查环阶、原文用的全集：能选的 + 装过的书 + 知道的自制法术 */
  get spellsAny(): Json[] { return [...this.spellsAll, ...[...this.bookSpells.values()].flat(), ...this.brewKnown()]; }

  /** 能选的法术：2024 玩家手册 + 战役启用的书 + 资料库单独覆盖的那几条（被 2024 重印的不算）+ 自制书里的新法术 */
  get spellsAll(): Json[] {
    if (this._spellsAll) return this._spellsAll;
    const out: Json[] = [...(this.data.spellsXphb?.spell || []), ...this.brewSpells];
    for (const [src, list] of this.bookSpells) {
      for (const s of list) {
        if (Source.isReprinted(s)) continue;
        if (Source.extra.has(src) || Source.isCovered(s)) out.push(s);
      }
    }
    this._spellsAll = out;
    return out;
  }

  /** 按名字找法术（O(1) 缓存索引：能选的里面先找，再找所有装过的书） */
  spellByName(name: string): Json | null {
    if (!name) return null;
    if (!this._spellMap) {
      const map = new Map<string, Json>();
      for (const s of this.spellsAll) {
        if (s?.name && !map.has(s.name)) map.set(s.name, s);
      }
      for (const list of this.bookSpells.values()) {
        for (const s of list) {
          if (s?.name && !map.has(s.name)) map.set(s.name, s);
        }
      }
      this._spellMap = map;
    }
    return this._spellMap.get(name) ?? null;
  }

  get races2024(): Json[] {
    const src = this.data.races?.race;
    if (this._races2024 && this._races2024.src === src) return this._races2024.list;
    const list = (src || []).filter((r: Json) => Source.isCore2024(r));
    this._races2024 = { src, list };
    return list;
  }
  get backgrounds2024(): Json[] {
    const src = this.data.backgrounds?.background;
    if (this._backgrounds2024 && this._backgrounds2024.src === src) return this._backgrounds2024.list;
    const list = (src || []).filter((b: Json) => Source.isCore2024(b));
    this._backgrounds2024 = { src, list };
    return list;
  }
  get feats2024(): Json[] {
    const src = this.data.feats?.feat;
    if (this._feats2024 && this._feats2024.src === src) return this._feats2024.list;
    const list = (src || []).filter((f: Json) => Source.isCore2024(f));
    this._feats2024 = { src, list };
    return list;
  }
  get racesAll(): Json[] { return this.data.races?.race || []; }
  get backgroundsAll(): Json[] { return this.data.backgrounds?.background || []; }
  get featsAll(): Json[] { return this.data.feats?.feat || []; }
  /**
   * 按名字存的东西（种族 / 背景 / 专长）的显示名：资料库里覆盖过就显示覆盖后的名字。
   * 值（char.race 等）仍然是原始名字 —— 键不变，规则和对数据的引用都照旧对得上。
   */
  labelOfName(name: string): string {
    if (!name) return name;
    for (const kind of ['races', 'backgrounds', 'feats'] as const) {
      const hit = this.findByName(kind, name);
      if (hit) return Source.labelOf(hit);
    }
    return name;
  }
  get weapons2024(): Json[] {
    const src = this.data.itemsBase?.baseitem;
    if (this._weapons2024 && this._weapons2024.src === src) return this._weapons2024.list;
    const list = (src || []).filter((x: Json) => x.weapon && (Source.OFFICIAL_2024.has(x.source) || x.edition === 'one'));
    this._weapons2024 = { src, list };
    return list;
  }
  get armors2024(): Json[] {
    const src = this.data.itemsBase?.baseitem;
    if (this._armors2024 && this._armors2024.src === src) return this._armors2024.list;
    const list = (src || []).filter((x: Json) => x.armor && (Source.OFFICIAL_2024.has(x.source) || x.edition === 'one'));
    this._armors2024 = { src, list };
    return list;
  }
  get gear2024(): Json[] {
    const src = this.data.itemsBase?.baseitem;
    if (this._gear2024 && this._gear2024.src === src) return this._gear2024.list;
    const list = (src || []).filter((x: Json) => !x.weapon && !x.armor && (Source.OFFICIAL_2024.has(x.source) || x.edition === 'one'));
    this._gear2024 = { src, list };
    return list;
  }
}
