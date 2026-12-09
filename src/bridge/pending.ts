/**
 * 挂账：遭遇里还没归档的变化，挂在人物卡上（CARD-LIVE.md）。
 *
 * 卡分两半：建卡半边（属性、职业、装备…）和记账半边（生命值、已用法术位 / 资源 / 生命骰、英雄激励、物品数量、身上的效应）。
 * 卡在一场没归档的遭遇里时，记账半边以遭遇为准：遭遇每笔事务（含撤销、事后裁定）之后，把这个人在遭遇里的样子
 * 整份写成挂账（绝对值，不是差量）；卡面显示「卡 + 挂账」。归档时才把挂账真正写进卡（`applyPending`）。
 *
 * 这里只依赖战斗引擎的数据形状和装备槽常量，不算人物卡：服务器也用它（战役遭遇由服务器写挂账、归档）。
 */
import type { ActiveEffect, Command, Duration, EncounterState, Id, ItemPart, LiveState } from '../combat/types';
import { BOTH_HANDS, HANDS, inHand } from '../sheet/slots';
import type { CharData } from '../sheet/character';

/** 物品在战斗里的资源 id 前缀（from-sheet.ts 生成，这里写回时按它认） */
export const ITEM_RES = '物品:';
export const CHARGE_RES = '物品充能:';
export const USES_RES = '物品次数:';
/** 英雄激励：战斗里是一个上限 1 的资源，卡上记在 char.inspiration */
export const INSPIRATION = '英雄激励';

/**
 * 带出遭遇的效应（存在卡上 `char.effects`、挂账的 `effects`）。
 * 和遭遇里的 ActiveEffect 同形，只是脱离了那场遭遇：承受者就是这张卡，来源只分「自己」和「别人（已不在场）」，
 * id 是卡上的编号（只用来接专注链：专注效应和它维持的效应一起带出来时还连着）。
 */
export interface CarriedEffect extends Omit<ActiveEffect, 'bearer' | 'source'> {
  source: 'self' | null;
  /** 来源不是自己时，记下是谁给的（只用来显示） */
  sourceName?: string;
}

export interface CardPending {
  encounter: { id: string; name: string; local: boolean };
  combatantId: Id;
  /** 截到第几笔事务 */
  atTx: number;
  live: LiveState;
  hpMax: number;
  /** 参与者的资源上限（引擎 id → 上限）：物品数量的写回要用 */
  resources: Record<string, number>;
  /** 引擎资源 id → 卡上 char.resources 的键（进遭遇时人物卡算好的；老遭遇没有，按键尾猜） */
  sheetKeys: Record<string, string>;
  /** item = 卡上那件武器的装备 id（老卡没有） */
  attacks: Array<{ id: string; name: string; held: boolean; twoHanded: boolean; item?: string }>;
  /** 物品资源池由卡上哪几件凑成（见 CombatantView.itemParts；老遭遇没有，按名字找第一件） */
  itemParts?: Record<string, ItemPart[]>;
  hitDice?: Record<number, number>;
  effects: CarriedEffect[];
  /** 法术位上限（环 → 个数，契约位已并进同环）和契约位：写回时把同环的已用拆成普通位 / 契约位 */
  slots?: Record<number, number>;
  pact?: PactInfo;
}

/** 挂账里各环的普通法术位数（去掉契约位） */
function regularMaxOf(p: Pick<CardPending, 'slots' | 'pact'>): Record<number, number> {
  const out: Record<number, number> = { ...(p.slots ?? {}) };
  if (p.pact) out[p.pact.level] = Math.max(0, (out[p.pact.level] ?? 0) - p.pact.count);
  return out;
}

/**
 * 契约法术位（邪术师）：卡上单独记在 `char.pactUsed`，普通法术位记在 `char.slots`；短休只恢复契约位。
 * 战斗里两种合成同环一个池（`slotsUsed[环]`），约定**先用契约位**——引擎短休恢复「契约环位 − 契约位数」正好对得上。
 * 老卡没有 pactUsed：那一环没有普通法术位时，`char.slots[契约环]` 记的就是契约位。
 */
export interface PactInfo { level: number; count: number }

/** 卡上已用的契约位 */
export function pactUsedOf(char: CharData, pact: PactInfo | null | undefined, regularAtLevel: number): number {
  if (!pact) return 0;
  const raw = char.pactUsed != null ? Number(char.pactUsed) : regularAtLevel ? 0 : Number(char.slots?.[pact.level]?.used);
  return Math.max(0, Math.min(pact.count, raw || 0));
}

/** 卡上的已用法术位合成战斗里的样子（环 → 已用，契约位并进同环）；regularMax：各环普通法术位数 */
export function mergedSlotsUsed(char: CharData, pact: PactInfo | null | undefined, regularMax: Record<number, number>): Record<number, number> {
  const out: Record<number, number> = {};
  for (const [lvl, st] of Object.entries(char.slots || {})) {
    const L = Number(lvl);
    if (pact && L === pact.level && !regularMax[L]) continue;   // 老卡：这一格记的是契约位，下面算
    const u = Number((st as { used?: number })?.used) || 0;
    if (u) out[L] = u;
  }
  if (pact) {
    const pu = pactUsedOf(char, pact, regularMax[pact.level] ?? 0);
    if (pu) out[pact.level] = (out[pact.level] ?? 0) + pu;
  }
  return out;
}

/** 持续时间折成轮数（1 分钟 = 10 轮） */
export function roundsOf(d: Pick<Duration, 'rounds' | 'minutes' | 'hours' | 'days'> | undefined): number {
  if (!d) return 0;
  return (d.rounds ?? 0) + (d.minutes ?? 0) * 10 + (d.hours ?? 0) * 600 + (d.days ?? 0) * 14400;
}

/** 有没有按时间算的期限（轮 / 分 / 时 / 天，或者上限） */
const timed = (d: Duration) => roundsOf(d) > 0 || roundsOf(d.max) > 0;

/**
 * 这个人身上哪些效应能带出遭遇：
 * - 「到某人的回合结束为止」这类按回合算的、待在区域里才有的：离开遭遇就结束，不带；
 * - 别人给的、又没有时间期限的（被擒抱、被魅惑到解除为止）：给的人不在了，不带；
 * - 专注维持的：专注效应（在施法者自己身上）也带出来时才带，否则专注一断它就该结束。
 */
export function carryEffects(state: EncounterState, id: Id): CarriedEffect[] {
  const mine = Object.values(state.effects).filter((e) => e.bearer === id);
  const keep = new Map<string, ActiveEffect>();
  for (const e of mine) {
    if (e.duration.instant || e.duration.until || e.zone) continue;
    const fromOther = e.source !== null && e.source !== id;
    if (fromOther && !timed(e.duration)) continue;
    keep.set(e.id, e);
  }
  // 专注链：维持它的专注效应得一起带出来
  for (const e of [...keep.values()]) {
    if (e.link && !keep.has(e.link.concentration)) keep.delete(e.id);
  }
  return [...keep.values()].map((e) => {
    const { bearer: _b, source, ...rest } = structuredClone(e);
    const other = source !== null && source !== id;
    return {
      ...rest,
      source: source === id ? 'self' : null,
      ...(other ? { sourceName: state.combatants[source]?.name ?? '别人' } : {}),
      timing: { ...rest.timing, tickOf: null },
    };
  });
}

/**
 * 卡上的效应 → 新遭遇里的 ActiveEffect（加参与者时一起带进来）。
 * id 用卡上的编号加前缀，避免和遭遇里分配的撞；专注链跟着改名。
 */
export function effectsIntoEncounter(list: CarriedEffect[] | undefined, bearer: Id): ActiveEffect[] {
  const rename = (eid: string) => `${bearer}~${eid}`;
  return (list ?? []).filter((e) => e && typeof e === 'object' && e.id && e.key).map((e) => {
    const { source, sourceName: _n, ...rest } = structuredClone(e);
    return {
      ...rest,
      id: rename(e.id),
      bearer,
      source: source === 'self' ? bearer : null,
      link: e.link ? { concentration: rename(e.link.concentration) } : null,
      timing: { ...rest.timing, tickOf: null },
    };
  });
}

/** 遭遇里这个人现在的样子 → 挂账（不在遭遇里了 = null） */
export function pendingOf(state: EncounterState, id: Id, encounter: CardPending['encounter'], atTx: number): CardPending | null {
  const c = state.combatants[id];
  if (!c) return null;
  const b = c.base;
  return {
    encounter,
    combatantId: id,
    atTx,
    live: structuredClone(c.live),
    hpMax: b.hpMax,
    resources: { ...b.resources },
    sheetKeys: { ...(b.sheetKeys ?? {}) },
    attacks: b.attacks.map((a) => ({ id: a.id, name: a.name, held: a.held !== false, twoHanded: (a.props ?? []).includes('双手'), ...(a.item ? { item: a.item } : {}) })),
    ...(b.itemParts ? { itemParts: structuredClone(b.itemParts) } : {}),
    ...(b.hitDice ? { hitDice: { ...b.hitDice } } : {}),
    effects: carryEffects(state, id),
    slots: { ...b.slots },
    ...(b.shortRest?.pact ? { pact: { ...b.shortRest.pact } } : {}),
  };
}

/** 比较两份挂账是不是一样（atTx 不算：没变化的事务不用重写） */
export function samePending(a: CardPending | null | undefined, b: CardPending | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return JSON.stringify({ ...a, atTx: 0 }) === JSON.stringify({ ...b, atTx: 0 });
}

/** 引擎资源 id → 卡上的键。老遭遇的参与者没带对照表：按卡上已有键的最后一段猜（`ability:来源:狂暴` ↔ 狂暴） */
function sheetKeyOf(char: CharData, p: CardPending, id: string): string | null {
  if (p.sheetKeys[id]) return p.sheetKeys[id];
  if (Object.keys(p.sheetKeys).length) return null;
  return Object.keys(char.resources || {}).find((k) => k.split(':').pop() === id) ?? null;
}

/**
 * 把挂账写进卡的记账半边（归档）。只写记账字段；建卡半边一概不碰。
 * 全是绝对值：同一份挂账写两遍结果一样。
 */
export function applyPending(char: CharData, p: CardPending): void {
  const live = p.live;
  const used = (id: string) => live.resourcesUsed[id] ?? 0;
  const eq: CharData[] = (char.equipment ||= []);
  const nameOf = (e: unknown) => (typeof e === 'string' ? e : (e as CharData)?.name);
  /**
   * 卡上那件：有 id 只按 id 找（找不到 = 已经用光拿掉了，不再按名字找，免得落到同名的下一摞上）；
   * 没有 id（老卡、老遭遇）按名字找第 nth 件
   */
  const find = (part: Pick<ItemPart, 'item' | 'name' | 'nth'>): number => {
    if (part.item) return eq.findIndex((e) => typeof e === 'object' && e?.id === part.item);
    let n = -1;
    return eq.findIndex((e) => nameOf(e) === part.name && ++n === part.nth);
  };
  /** 池子的组成：老遭遇没记，当成名字的第一件独占整个池 */
  const partsOf = (id: string, name: string, max: number): ItemPart[] => p.itemParts?.[id] ?? [{ name, nth: 0, max }];
  /** 用掉的按顺序分摊到各件（先用前面的）：返回 [第几件, 这件用了几] */
  const spread = (id: string, name: string, max: number) => {
    let left = Math.min(max, used(id));
    return partsOf(id, name, max).map((part) => {
      const u = Math.min(part.max, left);
      left -= u;
      return { part, i: find(part), used: u };
    });
  };
  const gone = new Set<number>();
  for (const [id, max] of Object.entries(p.resources)) {
    // 物品的次数池（长休一次之类）：记在卡上那件物品下
    if (id.startsWith(USES_RES)) {
      for (const { i, used: u } of spread(id, id.slice(USES_RES.length).split(':')[0], max)) {
        if (i >= 0 && typeof eq[i] === 'object') eq[i] = { ...eq[i], uses: { ...(eq[i].uses || {}), [id]: u } };
      }
    } else if (id.startsWith(CHARGE_RES)) {
      // 充能物品：用过几次
      for (const { i, used: u } of spread(id, id.slice(CHARGE_RES.length), max)) {
        if (i >= 0 && typeof eq[i] === 'object') eq[i] = { ...eq[i], chargesUsed: u };
      }
    } else if (id.startsWith(ITEM_RES)) {
      // 消耗品：每摞 = 带进来多少 − 这摞用掉多少；用光的整条去掉（最后统一删，免得下标乱）
      const name = id.slice(ITEM_RES.length);
      for (const { part, i, used: u } of spread(id, name, max)) {
        if (i < 0) continue;
        const left = Math.max(0, part.max - u);
        if (left <= 0) gone.add(i);
        else eq[i] = { ...(typeof eq[i] === 'string' ? { name } : eq[i]), qty: left };
      }
    }
  }
  // 战斗中拔出 / 收起的武器：改卡上的装备槽（收起 = 放回背包；拔出 = 放进空着的手，双手武器要两只手都空）
  for (const [attackId, held] of Object.entries(live.wield ?? {})) {
    const row = p.attacks.find((a) => a.id === attackId);
    if (!row || row.held === held) continue;
    const byId = row.item ? eq.findIndex((e) => typeof e === 'object' && e?.id === row.item) : -1;
    const i = byId >= 0 ? byId : eq.findIndex((e) => typeof e === 'object' && e?.name === row.name && (held ? !inHand(e.slot) : inHand(e.slot)));
    if (i < 0 || gone.has(i) || inHand(eq[i].slot) === held) continue;
    if (!held) { eq[i] = { ...eq[i], slot: null, equipped: false }; continue; }
    const taken = new Set(eq.filter((e, k) => !gone.has(k) && typeof e === 'object' && inHand(e?.slot)).map((e) => String(e.slot)));
    const free = HANDS.filter((h) => !taken.has(h) && !taken.has(BOTH_HANDS));
    const slot = row.twoHanded ? (free.length === 2 ? BOTH_HANDS : null) : free[0] ?? null;
    if (slot) eq[i] = { ...eq[i], slot, equipped: true };
  }
  if (gone.size) char.equipment = eq.filter((_, k) => !gone.has(k));
  char.hp = { ...(char.hp || {}), current: live.hp >= p.hpMax ? null : live.hp, temp: live.tempHp };
  char.deathSaves = { success: live.deathSaves.s, failure: live.deathSaves.f };
  // 法术位：契约环的已用拆成契约位（遭遇里记着几个是契约位）和普通位
  const slots: Record<string, { used: number }> = {};
  let pactUsed = 0;
  for (const [lvl, n] of Object.entries(live.slotsUsed)) {
    let u = n;
    if (p.pact && Number(lvl) === p.pact.level) { pactUsed = Math.min(u, p.pact.count, live.pactUsed ?? Math.min(u, p.pact.count)); u -= pactUsed; }
    if (u) slots[lvl] = { used: u };
  }
  char.slots = slots;
  if (p.pact) char.pactUsed = pactUsed;
  if (p.hitDice && Object.keys(p.hitDice).length) {
    const spent: Record<string, number> = {};
    for (const [faces, max] of Object.entries(p.hitDice)) {
      const u = Math.min(max, live.hitDiceUsed?.[Number(faces)] ?? 0);
      if (u > 0) spent[faces] = u;
    }
    char.hitDiceSpent = spent;
  }
  if (INSPIRATION in p.resources) char.inspiration = !used(INSPIRATION);
  char.resources ||= {};
  for (const [id, n] of Object.entries(live.resourcesUsed)) {
    const key = sheetKeyOf(char, p, id);
    if (key) char.resources[key] = { ...(char.resources[key] || {}), used: n };
  }
  char.effects = structuredClone(p.effects);
}

/** 卡面显示用：卡 + 挂账（副本，不改原卡） */
export function withPending(char: CharData, p: CardPending | null | undefined): CharData {
  if (!p) return char;
  const out = structuredClone(char);
  applyPending(out, p);
  return out;
}

/**
 * 战斗外让时间过去（长休 8 小时、短休 1 小时）：到期的效应去掉，没到期的记上过了多久。
 * 和引擎的 advanceTime 同一套算法；按回合算的（until）在遭遇外本来就不该有，见到就去掉。
 */
export function ageEffects(list: CarriedEffect[] | undefined, minutes: number): { left: CarriedEffect[]; ended: string[] } {
  const rounds = Math.round(minutes * 10);
  const left: CarriedEffect[] = [];
  const ended: string[] = [];
  for (const e of list ?? []) {
    const total = roundsOf(e.duration);
    const max = roundsOf(e.duration.max);
    const ticks = (e.timing?.ticks ?? 0) + rounds;
    if ((total > 0 && ticks >= total) || (max > 0 && ticks >= max) || e.duration.until) { ended.push(e.name); continue; }
    left.push(total > 0 || max > 0 ? { ...e, timing: { ...e.timing, ticks } } : e);
  }
  // 维持它的专注效应结束了，它也结束
  const ids = new Set(left.map((e) => e.id));
  const kept = left.filter((e) => !e.link || ids.has(e.link.concentration));
  for (const e of left) if (!kept.includes(e)) ended.push(e.name);
  return { left: kept, ended };
}

/** 力竭（按等级累加的状态）：键是 `XPHB:condition:力竭`，挂上后会带 `#名字` 后缀 */
const isExhaustion = (e: CarriedEffect) => e.key.split('#')[0] === 'XPHB:condition:力竭';

/**
 * 战斗外休息：短休 1 小时、长休 8 小时，到期的效应去掉；长休后力竭降一级（2024）。
 * notes 是给人看的「发生了什么」。
 */
export function restEffects(list: CarriedEffect[], kind: 'short' | 'long'): { left: CarriedEffect[]; notes: string[] } {
  const { left, ended } = ageEffects(list, kind === 'long' ? 480 : 60);
  const notes = ended.map((n) => `「${n}」结束`);
  if (kind === 'long') {
    for (let i = left.length - 1; i >= 0; i--) {
      const e = left[i];
      if (!isExhaustion(e)) continue;
      const level = Number(e.state?.level ?? 1) - 1;
      if (level <= 0) { left.splice(i, 1); notes.push('力竭消除'); }
      else { left[i] = { ...e, state: { ...e.state, level } }; notes.push(`力竭降到 ${level} 级`); }
    }
  }
  return { left, notes };
}

/** 效应还剩多久（给卡面看）：「7 小时 30 分」/「直到解除」 */
export function effectLeft(e: CarriedEffect): string {
  const total = roundsOf(e.duration) || roundsOf(e.duration.max);
  if (!total) return '直到解除';
  const r = Math.max(0, total - (e.timing?.ticks ?? 0));
  if (r < 10) return `${r} 轮`;
  const min = Math.floor(r / 10);
  if (min < 60) return `${min} 分钟`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

/**
 * 挂账期间在卡上改了记账半边：把改动翻成发给那场遭遇的命令（CARD-LIVE.md §2.4）。
 * before = 卡面上看到的（卡 + 挂账），after = 改完的。翻不了的（死亡豁免、新加效应）列在 unsupported 里。
 */
export function liveEditCommands(p: CardPending, before: CharData, after: CharData): { cmds: Command[]; unsupported: string[] } {
  const id = p.combatantId;
  const cmds: Command[] = [];
  const unsupported: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  // 生命值、临时生命值：直接设成卡上填的数
  const hpOf = (c: CharData) => ({ cur: c.hp?.current ?? p.hpMax, temp: Number(c.hp?.temp) || 0 });
  const h0 = hpOf(before), h1 = hpOf(after);
  if (h0.cur !== h1.cur || h0.temp !== h1.temp) cmds.push({ type: 'adjustHp', id, set: Math.max(0, Number(h1.cur) || 0), temp: Math.max(0, h1.temp) });
  // 资源：卡上的键 → 引擎 id
  const toEngine: Record<string, string> = {};
  for (const [eid, key] of Object.entries(p.sheetKeys)) toEngine[key] = eid;
  const keys = new Set([...Object.keys(before.resources || {}), ...Object.keys(after.resources || {})]);
  for (const key of keys) {
    const u0 = Number(before.resources?.[key]?.used) || 0, u1 = Number(after.resources?.[key]?.used) || 0;
    if (u0 === u1) continue;
    const eid = toEngine[key] ?? (Object.keys(p.sheetKeys).length ? undefined : key.split(':').pop());
    if (eid && eid in p.resources) cmds.push({ type: 'setUsage', id, resource: eid, used: u1 });
    else unsupported.push('资源');
  }
  // 法术位（契约位并进同环，和战斗里一样）
  const regMax = regularMaxOf(p);
  const s0 = mergedSlotsUsed(before, p.pact, regMax), s1 = mergedSlotsUsed(after, p.pact, regMax);
  for (const lvl of new Set([...Object.keys(s0), ...Object.keys(s1)])) {
    const u0 = s0[Number(lvl)] ?? 0, u1 = s1[Number(lvl)] ?? 0;
    if (u0 !== u1) cmds.push({ type: 'setUsage', id, slot: Number(lvl), used: u1 });
  }
  // 契约位：总数改完再把其中几个是契约位定准（不然按「先算契约位」猜）
  if (p.pact) {
    const reg = regMax[p.pact.level] ?? 0;
    const pu0 = pactUsedOf(before, p.pact, reg), pu1 = pactUsedOf(after, p.pact, reg);
    if (pu0 !== pu1 || (s0[p.pact.level] ?? 0) !== (s1[p.pact.level] ?? 0)) cmds.push({ type: 'setUsage', id, slot: p.pact.level, used: pu1, pact: true });
  }
  // 生命骰
  const faces = new Set([...Object.keys(before.hitDiceSpent || {}), ...Object.keys(after.hitDiceSpent || {})]);
  for (const f of faces) {
    const u0 = Number(before.hitDiceSpent?.[f]) || 0, u1 = Number(after.hitDiceSpent?.[f]) || 0;
    if (u0 !== u1) cmds.push({ type: 'setUsage', id, hitDie: Number(f), used: u1 });
  }
  // 英雄激励：「用掉 1」= 没有
  if (!!before.inspiration !== !!after.inspiration && INSPIRATION in p.resources) cmds.push({ type: 'setUsage', id, resource: INSPIRATION, used: after.inspiration ? 0 : 1 });
  // 效应：移除 → removeEffect；力竭改级 → setEffectLevel；新加的翻不了（去战斗页加）
  const e0 = (before.effects || []) as CarriedEffect[], e1 = (after.effects || []) as CarriedEffect[];
  for (const e of e0) {
    const now = e1.find((x) => x.id === e.id);
    if (!now) cmds.push({ type: 'removeEffect', id: e.id });
    else if (Number(now.state?.level ?? 0) !== Number(e.state?.level ?? 0)) cmds.push({ type: 'setEffectLevel', id: e.id, level: Number(now.state?.level) || 0 });
  }
  if (e1.some((x) => !e0.find((e) => e.id === x.id))) unsupported.push('新加的效应');
  if (!same(before.deathSaves, after.deathSaves)) unsupported.push('死亡豁免');
  return { cmds, unsupported: [...new Set(unsupported)] };
}
