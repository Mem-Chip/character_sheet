/**
 * 账户资料库：条目到两个规则层的映射（卡面 HomeRuleEntry、战斗 HouseRule）。
 *
 * 两种 part：
 * - 覆盖官方：key 就是官方条目键。卡面的 covers、战斗的房规键都用它。
 * - 新内容：key 写 `HR:<part.id>`。卡上这条能力的键（sourceKeyOf）也是 `HR:<id>`，两边天然对上。
 *
 * 纯逻辑，浏览器和 Node 共用。
 */
import type { HouseRule } from '../combat';
import type { HomeRuleEntry } from '../sheet';
import type { ItemMode, LibraryItem, ResPart } from './types';
import { brewSource } from './brew';
import { homeruleKey, isCoreKey, isHomeruleKey, parseKey, sourceOfKey } from '../keys';

/** key 是不是在覆盖官方（`HR:` 开头的是新内容） */
export const isOverrideKey = (key: string): boolean => !isHomeruleKey(key);

/** 这条 part 在引擎里的条目键 */
export const ruleKeyOf = (p: ResPart): string => (isOverrideKey(p.key) ? p.key : homeruleKey(p.id));

/** 这条 part 覆盖了哪条官方条目（新内容 = 空） */
export const coversOf = (p: ResPart): string => (isOverrideKey(p.key) ? p.key : '');

const arr = <T>(x: unknown): T[] => (Array.isArray(x) ? (x as T[]) : []);

/** 这条 part 有没有卡面数据（四个数组里有东西才算） */
export const hasSheetData = (p: ResPart): boolean =>
  !!p.sheet && (['mods', 'grants', 'choices', 'resources'] as const).some((k) => arr(p.sheet?.[k]).length > 0);

/**
 * 这条内容是「新资源」还是「覆盖规则」：新建时选过就按选的；老数据按内容推断 ——
 * 带自制书的是新资源；覆盖了官方条目的是覆盖规则；都是新内容的，要在卡上勾的（勾了「选了才生效」、或者只写了战斗数据）是新资源，其余（对所有角色生效）算家规。
 */
export function modeOf(item: LibraryItem): ItemMode {
  if (item.mode === 'new' || item.mode === 'rule') return item.mode;
  if (item.brew) return 'new';
  const own = `${brewSource(item.id)}:`;
  const parts = item.parts ?? [];
  if (parts.some((p) => isOverrideKey(p.key) && !String(p.key).startsWith(own))) return 'rule';
  // 老规矩里只写了战斗数据的新内容也按「选了才生效」处理（见 homeRuleOf），所以也算新资源
  return parts.some((p) => p.pickable || (!!p.combat && !hasSheetData(p))) ? 'new' : 'rule';
}

/**
 * part → 卡面家规条目；不进卡面的返回 null。
 *
 * **只写战斗数据的一条不进卡面**：它的键虽然是官方键（covers 非空），但一条空的卡面家规会把官方
 * 卡面数据顶掉。所以只有在真的带了卡面数据、或者「选了才生效」时才出条目。
 * 「选了才生效」只对新内容有意义（覆盖官方是按能力键生效的），所以覆盖官方的那种不设 pickable。
 */
export function homeRuleOf(p: ResPart, item: LibraryItem): HomeRuleEntry | null {
  const covers = coversOf(p);
  // 本版删除：一条空的、标着 removed 的覆盖 —— 顶掉官方卡面数据，特性列表里也不显示
  if (p.removed && covers) return { id: p.id, name: p.name || item.name, text: p.text ?? '（本版删除）', covers, removed: true, mods: [], grants: [], choices: [], resources: [] };
  // 只写了战斗数据的**新内容**：也要上卡（不然卡上没这项能力，它的键进不了战斗，勾了等于没勾）。
  // 新内容不覆盖任何官方条目，没有「空家规顶掉官方数据」的问题；按「选了才生效」处理，免得挂到战役就套给全团。
  const combatOnly = !covers && !!p.combat && !hasSheetData(p);
  // 新资源：卡上加了才生效；覆盖规则里的家规（不针对哪一条）：对范围里所有角色生效；老数据按 part 自己的勾
  const mode = item.mode;
  const pickable = !covers && (mode === 'new' ? true : mode === 'rule' ? false : (!!p.pickable || combatOnly));
  // 只写了战斗数据的家规（对所有角色生效的那种）也要上卡：卡上有这个键，战斗里才有这项能力
  if (!hasSheetData(p) && !pickable && !combatOnly) return null;
  // 次数池：卡面没写、战斗数据里声明了（`entry.resources`）的，抄一份到卡面 —— 人物卡显示、记次数，进战斗时按同一个 id 对上
  const sheetRes = arr<Record<string, unknown>>(p.sheet?.resources);
  const resources = sheetRes.length || covers ? sheetRes : combatPoolsOf(p);
  return {
    id: p.id,
    name: p.name || item.name,
    text: p.text ?? item.text,
    covers,
    pickable,
    ...(item.kind === 'race' && pickable ? { forRace: item.name } : {}),
    mods: arr(p.sheet?.mods),
    grants: arr(p.sheet?.grants),
    choices: arr(p.sheet?.choices),
    resources,
  };
}

/** 战斗数据里声明的次数池 → 卡面资源的写法（同 id；名字没写就用 id） */
function combatPoolsOf(p: ResPart): Array<Record<string, unknown>> {
  const entry = (p.combat?.entry ?? null) as { resources?: unknown } | null;
  return arr<Record<string, unknown>>(entry?.resources)
    .filter((r) => r && typeof r.id === 'string' && r.formula !== undefined)
    .map((r) => ({ id: r.id, name: typeof r.name === 'string' && r.name ? r.name : r.id, formula: r.formula, recovery: r.recovery === 'short' ? 'short' : 'long' }));
}

export function homeRulesOf(item: LibraryItem): HomeRuleEntry[] {
  return (item.parts ?? []).map((p) => homeRuleOf(p, item)).filter((x): x is HomeRuleEntry => !!x);
}

/** part → 战斗房规；没有战斗部分返回 null */
export function houseRuleOf(p: ResPart, item: LibraryItem): HouseRule | null {
  const key = ruleKeyOf(p);
  if (p.removed && isOverrideKey(key)) return { id: p.id, key, text: String(p.text ?? '').trim() || `本版删除：${p.name || item.name}`, remove: true };
  const c = p.combat;
  if (!c) return null;
  return {
    id: p.id,
    key,
    text: String(p.text ?? item.text ?? '').trim() || p.name || item.name,
    ...(c.entry !== undefined ? { entry: c.entry as HouseRule['entry'], ...(isHomeruleKey(key) ? {} : { fill: true }) } : {}),
    ...(c.patch !== undefined ? { patch: c.patch } : {}),
    ...(c.value !== undefined ? { value: c.value } : {}),
  };
}

export function houseRulesOf(item: LibraryItem): HouseRule[] {
  return (item.parts ?? []).map((p) => houseRuleOf(p, item)).filter((x): x is HouseRule => !!x);
}

export const homeRulesFor = (items: LibraryItem[]): HomeRuleEntry[] => items.flatMap(homeRulesOf);
export const houseRulesFor = (items: LibraryItem[]): HouseRule[] => items.flatMap(houseRulesOf);

/** 从条目键猜类别（新写一条内容时要知道自己是什么；猜不出就算家规） */
export function kindOfKey(key: string): string {
  const kind = parseKey(String(key)).kind;
  if (kind === 'spell' || kind === 'item' || kind === 'monster' || kind === 'classFeature') return kind;
  if (kind === 'condition' || kind === 'action' || kind === 'homerule' || kind === 'core') return 'homerule';
  return 'feat';
}

/**
 * 这条内容带的来源书（条目键的前缀，比如 `XGE:spell:…` → XGE）。
 * 用在算卡上：自己的卡即使不在战役里，也要能选到这些书里的内容。
 */
export function sourcesOfItem(item: LibraryItem): string[] {
  const out = new Set<string>();
  if (item.source) out.add(String(item.source).toUpperCase());
  for (const p of item.parts ?? []) {
    const key = String(p.key ?? '');
    if (!key || isHomeruleKey(key) || isCoreKey(key)) continue;
    const src = sourceOfKey(key) ?? '';
    if (/^[A-Z0-9-]{1,24}$/.test(src)) out.add(src);
  }
  return [...out];
}

/**
 * 这张卡用不用**查看者自己**资料库那一层？
 * 绑了战役的卡一律只用这个战役挂载的内容（DM 的资源管理器说了算）——
 * 否则玩家能绕过 DM 用自己库里的私货，而且同一张卡玩家自己看和 DM 看算出来的不一样。
 */
export function usesOwnLibrary(char: { _campaign?: string } | null | undefined): boolean {
  return !char?._campaign;
}

/**
 * 这条内容覆盖 / 提供的**单个条目键**（不含 `HR:` 家规键和 `core.` 参数）。
 * 只放行这些条目，**不**放行它们所在的书 —— 否则导入一条 EFA 的种族会把战俑、龙纹家族一起放出来。
 */
export function coveredKeysOf(item: LibraryItem): string[] {
  const out = new Set<string>();
  for (const p of item.parts ?? []) {
    const key = String(p.key ?? '');
    if (!key || isHomeruleKey(key) || isCoreKey(key)) continue;
    out.add(key);
  }
  return [...out];
}

/**
 * 覆盖后的显示名（条目键 → 名字）。条目的名字优先用 part 自己的名字，没写才用内容的名字 ——
 * 一条内容可能带好几个 part（整个子职的特性），不能都叫同一个名字。
 */
export function namesOf(items: LibraryItem[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of items) {
    for (const p of item.parts ?? []) {
      const key = String(p.key ?? '');
      if (!key || isHomeruleKey(key) || isCoreKey(key)) continue;
      const name = String(p.name ?? item.name ?? '').trim();
      if (name) out[key] = name;
    }
  }
  return out;
}
