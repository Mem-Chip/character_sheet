/**
 * 自制书：资料库条目里带的一份 **5etools 格式**数据：子职（一条 subclass + 每级一条 subclassFeature），
 * 和 / 或新法术（spell，一条一个法术）。
 *
 * 为什么不用「覆盖官方」：改版子职的特性名字、等级和官方对不上（XGE 的牧人结社特性挂在 2 级，改版写 3 级），
 * 卡面显示的还是官方原文，硬凑键总有对不上的。自制书直接合进职业数据，卡上像官方子职一样选它，
 * 特性按它自己的等级出现、显示它自己的文字；每条特性的键（`<来源>:<职业>:<特性>:<等级>`）从这份数据来，
 * AI 写卡面 / 战斗数据也按这些键写，两边天然对上。
 *
 * 来源代号由条目 id 定（`HB-<id>`），各种 source / className / shortName 字段都由 normalizeBrew 补齐，
 * AI 和手写的人只需要写名字、职业、等级、原文。纯逻辑，浏览器和服务器共用。
 *
 * 新法术也走这里（不走 `HR:<id>` 家规）：家规键的法术进不了人物卡的法术表（法术表只认 5etools 的法术记录），
 * 战斗里也不被当成法术（不花法术位、不能升环）。带一份法术记录后，它合进 `DataStore.spellsAll`，
 * 卡上能像官方法术一样学 / 准备，进战斗的键是 `HB-<id>:spell:<名字>`，战斗数据按这个键写。
 */
import type { Json } from '../sheet';

export interface Brew {
  /** 子职：正好一条，或者没有（只带法术的自制书） */
  subclass: Json[];
  subclassFeature: Json[];
  /** 新法术（5etools 的 spell 记录） */
  spell?: Json[];
}

/** 学派代号 → 中文（和 src/sheet/constants.ts 的 SCHOOL_CN 一样） */
export const BREW_SCHOOLS: Record<string, string> = { A: '防护', C: '咒法', D: '预言', E: '惑控', V: '塑能', I: '幻术', N: '死灵', T: '变化' };
/** 能学法术的职业 */
export const BREW_CASTERS = ['吟游诗人', '牧师', '德鲁伊', '圣武士', '游侠', '术士', '魔契师', '法师', '奇械师'];

/** 能挂子职的职业（中文名，和 5etools 数据的 className 一致） */
export const BREW_CLASSES = ['野蛮人', '吟游诗人', '牧师', '德鲁伊', '战士', '武僧', '圣武士', '游侠', '游荡者', '术士', '魔契师', '法师', '奇械师'];

/** 这条内容的自制书来源代号 */
export const brewSource = (itemId: string): string => `HB-${String(itemId).replace(/^hr-/, '').toUpperCase()}`.slice(0, 24);

const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x);
const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '');

/** 检查一份自制书的结构；返回问题（空 = 没问题） */
export function checkBrew(raw: unknown): string[] {
  const p: string[] = [];
  if (!isObj(raw)) return ['自制书要是一个对象：{ "subclass": [ … ], "subclassFeature": [ … ] }（或者 { "spell": [ … ] }）'];
  const spells = Array.isArray(raw.spell) ? raw.spell : [];
  if (raw.spell !== undefined && !Array.isArray(raw.spell)) p.push('spell 要是数组');
  p.push(...spells.flatMap((sp: unknown, i: number) => checkSpell(sp).map((m) => `spell[${i}]：${m}`)));
  const spellNames = spells.map((sp: Json) => str(sp?.name));
  if (new Set(spellNames).size !== spellNames.length) p.push('spell 里有两条同名法术');
  // 只带法术的自制书：没有子职那部分
  const onlySpells = spells.length > 0 && !(Array.isArray(raw.subclass) && raw.subclass.length) && !(Array.isArray(raw.subclassFeature) && raw.subclassFeature.length);
  if (onlySpells) return JSON.stringify(raw).length > 300_000 ? [...p, '自制书太大了'] : p;
  const subs = Array.isArray(raw.subclass) ? raw.subclass : [];
  if (subs.length !== 1) p.push('subclass 里要正好一条（一份自制书写一个子职）');
  const sc = subs[0];
  if (isObj(sc)) {
    if (!str(sc.name)) p.push('子职缺 name');
    if (!BREW_CLASSES.includes(str(sc.className))) p.push(`子职的 className 要是职业的中文名（${BREW_CLASSES.join('、')}）`);
    if (sc.additionalSpells !== undefined && !Array.isArray(sc.additionalSpells)) p.push('additionalSpells 要是数组（写法同 5etools：[{ "prepared": { "3": ["命令术"], "5": ["…"] } }]）');
  } else if (subs.length) p.push('subclass[0] 要是对象');
  const feats = Array.isArray(raw.subclassFeature) ? raw.subclassFeature : null;
  if (!feats?.length) p.push('subclassFeature 至少要有一条（每级的特性各一条）');
  const seen = new Set<string>();
  (feats ?? []).forEach((f: unknown, i: number) => {
    const at = `subclassFeature[${i}]`;
    if (!isObj(f)) { p.push(`${at} 要是对象`); return; }
    if (!str(f.name)) p.push(`${at} 缺 name`);
    if (/[:#]/.test(str(f.name))) p.push(`${at} 的名字里不能有「:」「#」（它们是条目键的分隔符）`);
    if (!Number.isInteger(f.level) || f.level < 1 || f.level > 20) p.push(`${at}（${str(f.name)}）的 level 要是 1～20 的整数`);
    if (!Array.isArray(f.entries) || !f.entries.length) p.push(`${at}（${str(f.name)}）缺 entries（原文，5etools 的 entries 数组）`);
    const k = `${str(f.name)}|${f.level}`;
    if (seen.has(k)) p.push(`${at}：同一级有两条同名特性「${str(f.name)}」`);
    seen.add(k);
  });
  if (JSON.stringify(raw).length > 300_000) p.push('自制书太大了');
  return p;
}

/**
 * 补齐 5etools 的关联字段（来源、职业来源、shortName、subclassFeatures 引用），去掉没用的字段。
 * 先 checkBrew 过了再调。
 */
export function normalizeBrew(raw: Json, source: string): Brew {
  const spell = (Array.isArray(raw.spell) ? raw.spell : []).map((sp: Json) => normalizeSpell(sp, source));
  const withSpells = (b: Brew): Brew => (spell.length ? { ...b, spell } : b);
  if (!Array.isArray(raw.subclass) || !raw.subclass.length) return withSpells({ subclass: [], subclassFeature: [] });
  const sc = raw.subclass[0];
  const className = str(sc.className);
  const name = str(sc.name);
  const shortName = str(sc.shortName) || name;
  const feats = (raw.subclassFeature as Json[]).map((f) => ({
    name: str(f.name), level: f.level, entries: f.entries,
    source, className, classSource: 'XPHB', subclassShortName: shortName, subclassSource: source,
  })).sort((a, b) => a.level - b.level);
  return withSpells({
    subclass: [{
      name, shortName, source, className, classSource: 'XPHB',
      // edition one = 2024 版：建卡页的子职列表只列 2024 的
      edition: 'one',
      ...(Array.isArray(sc.additionalSpells) ? { additionalSpells: sc.additionalSpells } : {}),
      subclassFeatures: feats.map((f) => `${f.name}|${className}|XPHB|${shortName}|${source}|${f.level}`),
    }],
    subclassFeature: feats,
  });
}

/** 自制书里每条特性在卡上的条目键（和 sourceKeyOf 一致） */
export function brewFeatureKeys(b: Brew): Array<{ key: string; name: string; level: number }> {
  return b.subclassFeature.map((f) => ({ key: `${f.source}:${f.className}:${f.name}:${f.level}`, name: f.name, level: f.level }));
}

/** 自制书里每道法术的条目键（和 from-sheet 的 sourceKeys 一致：`<来源>:spell:<名字>`） */
export function brewSpellKeys(b: Brew): Array<{ key: string; name: string; level: number }> {
  return (b.spell ?? []).map((sp) => ({ key: `${sp.source}:spell:${sp.name}`, name: sp.name, level: sp.level }));
}

const TIME_UNITS = ['action', 'bonus', 'reaction', 'minute', 'hour'];
const DUR_UNITS = ['round', 'minute', 'hour', 'day'];

/** 一条法术记录的结构（5etools 格式；表单生成的一定过） */
export function checkSpell(sp: unknown): string[] {
  const p: string[] = [];
  if (!isObj(sp)) return ['要是对象'];
  const name = str(sp.name);
  if (!name) p.push('缺 name');
  if (/[:#]/.test(name)) p.push(`名字「${name}」里不能有「:」「#」（它们是条目键的分隔符）`);
  if (!Number.isInteger(sp.level) || sp.level < 0 || sp.level > 9) p.push('level 要是 0～9 的整数（0 = 戏法）');
  if (!(str(sp.school) in BREW_SCHOOLS)) p.push(`school 要是学派代号（${Object.entries(BREW_SCHOOLS).map(([k, v]) => `${k} ${v}`).join('、')}）`);
  if (!Array.isArray(sp.entries) || !sp.entries.length) p.push('缺 entries（法术原文）');
  if (sp.time !== undefined && !(Array.isArray(sp.time) && sp.time.every((t: Json) => isObj(t) && TIME_UNITS.includes(t.unit)))) p.push(`time 要写成 [{ "number": 1, "unit": "action" }]（unit：${TIME_UNITS.join(' / ')}）`);
  if (sp.duration !== undefined && !(Array.isArray(sp.duration) && sp.duration.every((d: Json) => isObj(d) && typeof d.type === 'string'))) p.push('duration 要写成 [{ "type": "instant" }] 或 [{ "type": "timed", "duration": { "type": "minute", "amount": 1 }, "concentration": true }]');
  if (sp.class !== undefined && !(Array.isArray(sp.class) && sp.class.every((c: unknown) => BREW_CASTERS.includes(str(typeof c === 'string' ? c : (c as Json)?.name))))) p.push(`class 要是职业中文名的数组（${BREW_CASTERS.join('、')}）`);
  return p;
}

/** 补上来源、整理成程序认的那几个字段（多余的丢掉） */
function normalizeSpell(sp: Json, source: string): Json {
  const pick = (k: string) => (sp[k] !== undefined ? { [k]: sp[k] } : {});
  return {
    name: str(sp.name), source, level: sp.level, school: str(sp.school),
    time: Array.isArray(sp.time) && sp.time.length ? sp.time : [{ number: 1, unit: 'action' }],
    range: isObj(sp.range) ? sp.range : { type: 'point', distance: { type: 'self' } },
    components: isObj(sp.components) ? sp.components : {},
    duration: Array.isArray(sp.duration) && sp.duration.length ? sp.duration : [{ type: 'instant' }],
    entries: sp.entries,
    ...pick('entriesHigherLevel'),
    ...(isObj(sp.meta) && sp.meta.ritual ? { meta: { ritual: true } } : {}),
    // 职业法术列表：pools.ts 的 spellInClassList 最后认条目自带的 class
    class: (Array.isArray(sp.class) ? sp.class : []).map((c: Json) => str(typeof c === 'string' ? c : c?.name)).filter(Boolean),
    ...pick('damageInflict'), ...pick('savingThrow'),
  };
}

/* ───────── 表单 ↔ 法术记录（资料库编辑器里写新法术用，不让人手写 5etools JSON） ───────── */

export interface SpellForm {
  level: number;
  school: string;
  /** 施法时间：action / bonus / reaction / minute / hour */
  timeUnit: string;
  timeN: number;
  /** 距离：self 自身 / touch 触及 / feet 若干尺 / sight 视线 / unlimited 无限 */
  range: string;
  rangeFt: number;
  v: boolean; s: boolean; m: string;
  /** 持续时间：instant 立即 / timed 一段时间 / permanent 直到被解除 */
  dur: string;
  durN: number;
  durUnit: string;
  concentration: boolean;
  ritual: boolean;
  classes: string[];
  /** 升环施法（空 = 没有） */
  higher: string;
}

export const blankSpellForm = (): SpellForm => ({
  level: 1, school: 'V', timeUnit: 'action', timeN: 1, range: 'feet', rangeFt: 60, v: true, s: true, m: '',
  dur: 'instant', durN: 1, durUnit: 'minute', concentration: false, ritual: false, classes: [], higher: '',
});

/** 原文按空行 / 换行拆成段落 */
const paras = (text: string): string[] => text.split(/\n\s*\n|\r?\n/).map((x) => x.trim()).filter(Boolean);
const flat = (x: unknown): string => (typeof x === 'string' ? x : Array.isArray(x) ? x.map(flat).join('\n') : isObj(x) && Array.isArray(x.entries) ? flat(x.entries) : '');

/** 表单 + 名字 + 原文 → 一条法术记录（来源由 normalizeBrew 补） */
export function spellOfForm(f: SpellForm, name: string, text: string): Json {
  const dist = f.range === 'feet' ? { type: 'feet', amount: Math.max(0, Math.round(f.rangeFt) || 0) } : { type: f.range };
  return {
    name: name.trim(), level: f.level, school: f.school,
    time: [{ number: Math.max(1, Math.round(f.timeN) || 1), unit: f.timeUnit }],
    range: { type: 'point', distance: dist },
    components: { ...(f.v ? { v: true } : {}), ...(f.s ? { s: true } : {}), ...(f.m.trim() ? { m: f.m.trim() } : {}) },
    duration: [f.dur === 'timed'
      ? { type: 'timed', duration: { type: f.durUnit, amount: Math.max(1, Math.round(f.durN) || 1) }, ...(f.concentration ? { concentration: true } : {}) }
      : { type: f.dur }],
    entries: paras(text).length ? paras(text) : [name.trim()],
    ...(f.higher.trim() ? { entriesHigherLevel: [{ type: 'entries', name: f.level === 0 ? '戏法强化' : '升环施法', entries: paras(f.higher) }] } : {}),
    ...(f.ritual ? { meta: { ritual: true } } : {}),
    class: f.classes,
  };
}

/** 法术记录 → 表单（读不懂的字段用缺省值） */
export function formOfSpell(sp: Json): SpellForm {
  const b = blankSpellForm();
  const t = sp?.time?.[0];
  const d = sp?.range?.distance;
  const du = sp?.duration?.[0];
  const m = sp?.components?.m;
  return {
    level: Number.isInteger(sp?.level) ? sp.level : b.level,
    school: str(sp?.school) in BREW_SCHOOLS ? sp.school : b.school,
    timeUnit: TIME_UNITS.includes(t?.unit) ? t.unit : b.timeUnit,
    timeN: Number(t?.number) || 1,
    range: d?.type === 'feet' ? 'feet' : ['self', 'touch', 'sight', 'unlimited'].includes(d?.type) ? d.type : b.range,
    rangeFt: d?.type === 'feet' ? Number(d.amount) || 0 : b.rangeFt,
    v: !!sp?.components?.v, s: !!sp?.components?.s, m: typeof m === 'string' ? m : str(m?.text),
    dur: du?.type === 'timed' || du?.type === 'permanent' ? du.type : 'instant',
    durN: Number(du?.duration?.amount) || 1,
    durUnit: DUR_UNITS.includes(du?.duration?.type) ? du.duration.type : 'minute',
    concentration: !!du?.concentration,
    ritual: !!sp?.meta?.ritual,
    classes: (Array.isArray(sp?.class) ? sp.class : []).map((c: Json) => str(typeof c === 'string' ? c : c?.name)).filter(Boolean),
    higher: flat(sp?.entriesHigherLevel),
  };
}

/** 法术记录的原文（表单回填「说明」用） */
export const spellText = (sp: Json): string => flat(sp?.entries);
