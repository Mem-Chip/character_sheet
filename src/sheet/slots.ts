/**
 * 装备槽：物品「装备在哪」。
 *
 * - 右手 / 左手：拿着的东西（武器、盾牌）。双手武器（2H）占「双手」= 两只手都占。
 *   只有拿在手上的武器算进攻击（借机攻击、动作栏都看它）。
 * - 头部 / 手部 / 脚部 / 身体 / 腿部：穿戴的，每个槽一件。护甲只能放身体。
 * - 随身：戒指、项链这类不占位置的魔法物品，不限件数。
 * - 自定义槽（char.customSlots）：玩家自己加的，每个一件。
 *
 * 卡上存的是 equipment[i].slot；`equipped` 跟着槽位走（有槽 = 装备中），老代码照旧读 equipped。
 * 老卡只有 equipped: true 没有 slot：按物品种类自动放（armor → 身体、盾牌 → 左手、武器 → 空着的手…），放不下的回背包。
 */
import type { Json } from './store';

export const HANDS = ['右手', '左手'] as const;
export const BOTH_HANDS = '双手';
export const WORN = ['头部', '手部', '脚部', '身体', '腿部'] as const;
/** 不限件数的槽 */
export const LOOSE = '随身';
export const DEFAULT_SLOTS: string[] = [...HANDS, ...WORN, LOOSE];

const isHand = (s: string | null | undefined) => s === '右手' || s === '左手' || s === BOTH_HANDS;
/** 拿在手上（右手、左手、双手） */
export const inHand = (slot: string | null | undefined): boolean => isHand(slot);

const typeOf = (ent: Json | null | undefined) => String(ent?.type ?? '').split('|')[0];
const props = (ent: Json | null | undefined) => (ent?.property || []).map((p: unknown) => String(p).split('|')[0]);
export const isShield = (ent: Json | null | undefined) => typeOf(ent) === 'S';
export const isTwoHanded = (ent: Json | null | undefined) => !!ent?.weapon && props(ent).includes('2H');
const isMelee = (ent: Json | null | undefined) => !!ent?.weapon && typeOf(ent) === 'M';
const isMagic = (ent: Json | null | undefined) => !!ent && ((ent.rarity && ent.rarity !== 'none') || !!ent.reqAttune);

/** 穿戴物按名字猜部位（数据里没有部位字段） */
const WEAR_RE: Array<[RegExp, string]> = [
  [/头盔|帽|冠|头饰|头环|头巾|面具|护目镜|眼镜/, '头部'],
  [/手套|护手|臂铠|臂甲|护腕|臂环/, '手部'],
  [/靴|鞋/, '脚部'],
  [/裤|护腿|胫甲/, '腿部'],
  [/服装|衣|袍|斗篷|披风|外套/, '身体'],
];

/** 这件东西能放进哪些槽（第一个是默认）；空 = 不能装备（只能放背包） */
export function slotsFor(ent: Json | null | undefined, name: string, custom: string[] = []): string[] {
  if (ent?.armor) return ['身体'];
  if (isShield(ent)) return ['左手', '右手'];
  if (ent?.weapon) return isTwoHanded(ent) ? [BOTH_HANDS] : ['右手', '左手'];
  const nm = String(ent?.name ?? name);
  const worn = WEAR_RE.find(([re]) => re.test(nm))?.[1];
  const out: string[] = [];
  if (worn) out.push(worn);
  if (isMagic(ent) || worn) out.push(LOOSE);
  // 什么都能塞进自定义槽（玩家加槽就是为了放规则没想到的东西），也能拿在手上（火把、法器）
  out.push(...custom, ...HANDS);
  return [...new Set(out)];
}

/** 一张卡全部可用的槽 */
export function allSlots(customSlots: unknown): string[] {
  const custom = Array.isArray(customSlots) ? customSlots.map(String).filter((s) => s && !DEFAULT_SLOTS.includes(s) && s !== BOTH_HANDS) : [];
  return [...DEFAULT_SLOTS, ...new Set(custom)];
}

/**
 * 给装备列表排槽位：返回每件的槽（null = 在背包里）。
 * 已经写了槽的按写的来（冲突时先到先得，后来的回背包）；只有 equipped 没写槽的（老卡、起始装备）自动放：
 * 护甲 → 盾牌 → 近战武器 → 其余武器 → 其他，放不下就回背包。不是装备类的普通杂物（绳子、口粮）不放。
 */
export function assignSlots(items: Array<{ slot?: unknown; equipped?: unknown; name: string; _ent?: Json | null }>, customSlots?: unknown): Array<string | null> {
  const slots = allSlots(customSlots);
  const custom = slots.filter((s) => !DEFAULT_SLOTS.includes(s));
  const used = new Map<string, number>();
  const out: Array<string | null> = items.map(() => null);
  const free = (s: string) => (s === LOOSE ? true : s === BOTH_HANDS ? !used.has('右手') && !used.has('左手') : !used.has(s));
  const take = (i: number, s: string) => {
    if (s === BOTH_HANDS) { used.set('右手', i); used.set('左手', i); } else if (s !== LOOSE) used.set(s, i);
    out[i] = s;
  };
  // 1. 写了槽的
  items.forEach((it, i) => {
    const s = typeof it.slot === 'string' ? it.slot : null;
    if (!s || it.equipped === false) return;
    const ok = slotsFor(it._ent, it.name, custom).includes(s) && (s === BOTH_HANDS || slots.includes(s));
    if (!ok) return;
    if (free(s)) take(i, s);
    else if (isHand(s) && s !== BOTH_HANDS) { const other = s === '右手' ? '左手' : '右手'; if (free(other)) take(i, other); }
  });
  // 2. 只有 equipped 的：按优先级自动放
  const rank = (it: { _ent?: Json | null }) => {
    const e = it._ent;
    if (e?.armor) return 0;
    if (isShield(e)) return 1;
    if (isMelee(e)) return 2;
    if (e?.weapon) return 3;
    return 4;
  };
  const auto = items.map((it, i) => ({ it, i }))
    .filter(({ it }) => it.equipped && typeof it.slot !== 'string')
    .sort((a, b) => rank(a.it) - rank(b.it) || a.i - b.i);
  for (const { it, i } of auto) {
    const e = it._ent;
    // 杂物（不是武器、护甲、盾牌、穿戴物、魔法物品）：不自动装备
    const cand = slotsFor(e, it.name, []).filter((s) => !(isHand(s) && !e?.weapon && !isShield(e)));
    const s = cand.find(free);
    if (s) take(i, s);
  }
  return out;
}

/** 卡上原样存的装备 → 写上排好的槽（界面改槽之前先固化一遍，免得自动放的位置在改动后跳来跳去） */
export function materializeSlots(equipment: Json[], resolved: Json[], customSlots?: unknown): void {
  const s = assignSlots(equipment.map((e, i) => ({ ...e, _ent: resolved[i]?._ent ?? null })), customSlots);
  equipment.forEach((e, i) => {
    if (s[i]) { e.slot = s[i]; e.equipped = true; } else { delete e.slot; e.equipped = false; }
  });
}

/**
 * 装备条目的稳定 id（equipment[i].id）：战斗归档写回物品（数量、充能、次数、拔出收起）时按它找那一件，
 * 同名的两件（两摞治疗药水、两根火球魔杖）不会对错。存卡时补：没有的给一个；
 * 拆堆、复制出来撞了 id 的，后面那件换新的。只写成字符串的老条目改成 { name }。返回有没有改动。
 */
export function ensureItemIds(equipment: Json[] | undefined): boolean {
  if (!Array.isArray(equipment)) return false;
  let changed = false;
  const seen = new Set<string>();
  equipment.forEach((e, i) => {
    if (typeof e === 'string') { equipment[i] = e = { name: e, qty: 1, equipped: true }; changed = true; }
    if (!e || typeof e !== 'object') return;
    if (typeof e.id !== 'string' || !e.id || seen.has(e.id)) { e.id = newItemId(seen); changed = true; }
    seen.add(e.id);
  });
  return changed;
}

const newItemId = (taken: Set<string>): string => {
  for (;;) {
    const id = 'i' + Math.random().toString(36).slice(2, 10);
    if (!taken.has(id)) return id;
  }
};
