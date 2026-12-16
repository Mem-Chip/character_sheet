import { run, runBool, runInt, Unknown, type Ability, type Question } from '../expr';
import { kill, normType } from './damage';
import { freeSpellEntry, runNodes } from './exec';
import { zonesOfConcentration } from './space';
import { makeEnv, nameOf } from './scope';
import { viewVersionOf } from './reducer';
import { fireWindow } from './triggers';
import type { Tx } from './tx';
import type { ActiveEffect, AttackRow, Aura, Combatant, CombatantView, Duration, EffectId, EffectTemplate, Entry, GameEvent, Id, Node, StaticMod, TempWeapon, WeaponMod } from './types';
import { entryKeyOf, subOf } from '../keys';

/**
 * ActiveEffect 的生命周期（COMBAT-DESIGN §3.3 / §3.4）：施加、叠加与压制、隐含状态、专注链接、结束。
 * 持续时间的推进（回合开始/结束）在 turns.ts。
 */

export const CONC_KEY = 'concentration';

/** effectApplied 窗口套了几层（按事务记，见 applyEffect） */
const applyDepth = new WeakMap<Tx, number>();

export interface ActiveTpl {
  effect: ActiveEffect;
  tpl: EffectTemplate;
  key: string;
  implied: boolean;
}

export const tplName = (key: string, tpl: EffectTemplate): string => tpl.name ?? subOf(key) ?? key;

export function templateOf(tx: Tx, e: ActiveEffect): EffectTemplate | null {
  return e.inline ?? tx.rules.template(e.key);
}

export function effectsOf(tx: Tx, bearer: Id): ActiveEffect[] {
  return Object.values(tx.state.effects).filter((e) => e.bearer === bearer).sort((a, b) => a.appliedSeq - b.appliedSeq);
}

/**
 * 承受者身上**正在生效**的模板：未被压制的效应 + 它们隐含的状态（递归、去重）。
 * 麻痹和震慑都隐含失能 —— 失能只算一次。
 */
export function activeTemplates(tx: Tx, bearer: Id): ActiveTpl[] {
  const effs = effectsOf(tx, bearer);
  if (!effs.length) return [];
  const out: ActiveTpl[] = [];
  const seen = new Set<string>();
  const live = effs.filter((e) => !e.suppressed).map((e) => ({ e, tpl: templateOf(tx, e) }));
  if (!live.length) return [];
  // 压制（安定心神「魅惑、恐慌暂时失效」）：身上别的效应写了 suppresses，这几个状态 / 效应在它期间不算数（自己不压自己）
  const sup = new Set(live.flatMap((x) => x.tpl?.suppresses ?? []));
  const suppressedBy = (name: string, key: string, tpl: EffectTemplate) => sup.size > 0 && !tpl.suppresses?.length && (sup.has(name) || sup.has(key) || sup.has(entryKeyOf(key)));
  const visit = (effect: ActiveEffect, key: string, tpl: EffectTemplate, implied: boolean, depth: number) => {
    if (seen.has(key)) return;
    if (suppressedBy(tplName(key, tpl), key, tpl) || (!implied && suppressedBy(effect.name, key, tpl))) return;
    seen.add(key);
    out.push({ effect, tpl, key, implied });
    if (depth > 4) return;
    for (const ik of tpl.implies ?? []) {
      const r = tx.rules.resolveTemplate(ik, key);
      if (r) visit(effect, r.key, r.tpl, true, depth + 1);
    }
  };
  for (const { e, tpl } of live) {
    if (tpl) visit(e, e.key, tpl, false, 0);
  }
  return out;
}

/** 一个效应模板（连同它隐含的）算哪些状态：名字列表（恐惧术 → 恐慌） */
export function conditionsOfTemplate(tx: Tx, key: string, tpl: EffectTemplate, depth = 0): string[] {
  const out = (tpl.tags ?? []).includes('condition') ? [tplName(key, tpl)] : [];
  if (depth > 4) return out;
  for (const ik of tpl.implies ?? []) {
    const r = tx.rules.resolveTemplate(ik, key);
    if (r) out.push(...conditionsOfTemplate(tx, r.key, r.tpl, depth + 1));
  }
  return [...new Set(out)];
}

/**
 * 一串效果节点会施加哪些状态 —— 检定「防的是什么」：豁免失败那一支挂中毒，这次豁免就是「避免中毒的豁免」。
 * 从数据里直接读，不用另外标（抗毒剂、矮人韧性这类「对抗 X 状态的豁免有优势」看 roll.against）。
 */
export function conditionsInNodes(tx: Tx, nodes: Node[] | undefined, baseKey: string): string[] {
  const out: string[] = [];
  const walk = (ns: Node[] | undefined, depth: number) => {
    if (!ns || depth > 6) return;
    for (const n of ns) {
      if (n.kind === 'applyEffect') {
        const r = n.inline ? { key: `${baseKey}#${n.name ?? ''}`, tpl: n.inline } : n.template ? tx.rules.resolveTemplate(n.template, baseKey) : null;
        if (r) out.push(...conditionsOfTemplate(tx, r.key, r.tpl));
      }
      const o = n as unknown as Record<string, unknown>;
      for (const f of ['onFail', 'onHit', 'then', 'else', 'do']) if (Array.isArray(o[f])) walk(o[f] as Node[], depth + 1);
      if (n.kind === 'choose') for (const opt of n.options ?? []) walk(opt.do, depth + 1);
    }
  };
  walk(nodes, 0);
  return [...new Set(out)];
}

export function hasCondition(tx: Tx, bearer: Id, name: string): boolean {
  return activeTemplates(tx, bearer).some((a) => (a.tpl.tags ?? []).includes('condition') && tplName(a.key, a.tpl) === name);
}

/** 按名字或键找效应（含被压制的） */
export function findEffect(tx: Tx, bearer: Id, nameOrKey: string): ActiveEffect | undefined {
  // 专注效应的名字就是法术名：`self.effect('风暴法球')` 要找的是法术挂的那个效应（state 里记着环阶），专注排在最后
  const list = effectsOf(tx, bearer);
  return [...list.filter((e) => e.key !== CONC_KEY), ...list.filter((e) => e.key === CONC_KEY)].find(
    (e) =>
      e.name === nameOrKey ||
      e.key === nameOrKey ||
      entryKeyOf(e.key) === nameOrKey ||
      subOf(e.key) === nameOrKey,
  );
}

/**
 * 身上的力竭效应。哪个状态算力竭由规则书说（`core.exhaustion` 指向的条目），引擎不认名字 ——
 * `self.exhaustion`、长休降一级都看它。
 */
export function exhaustionEffect(tx: Tx, bearer: Id): ActiveEffect | undefined {
  const entry = entryKeyOf(tx.rules.coreOr('exhaustion', 'XPHB:condition:力竭'));
  return effectsOf(tx, bearer).find((x) => entryKeyOf(x.key) === entry);
}

export function exhaustionOf(tx: Tx, bearer: Id): number {
  const e = exhaustionEffect(tx, bearer);
  return e ? Number(e.state.level ?? 1) : 0;
}

export const roundsOf = (d?: { rounds?: number; minutes?: number; hours?: number; days?: number }): number =>
  d ? (d.rounds ?? 0) + (d.minutes ?? 0) * 10 + (d.hours ?? 0) * 600 + (d.days ?? 0) * 14400 : 0;

/* ------------------------------ 技能与荒野形态合并 ------------------------------ */

export const SKILL_DEFS: ReadonlyArray<readonly [en: string, cn: string, ability: 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha']> = [
  ['athletics', '运动', 'str'],
  ['acrobatics', '体操', 'dex'],
  ['sleight-of-hand', '巧手', 'dex'],
  ['stealth', '隐匿', 'dex'],
  ['arcana', '奥秘', 'int'],
  ['history', '历史', 'int'],
  ['investigation', '调查', 'int'],
  ['nature', '自然', 'int'],
  ['religion', '宗教', 'int'],
  ['animal-handling', '驯兽', 'wis'],
  ['insight', '洞悉', 'wis'],
  ['medicine', '医药', 'wis'],
  ['perception', '察觉', 'wis'],
  ['survival', '生存', 'wis'],
  ['deception', '欺瞒', 'cha'],
  ['intimidation', '威吓', 'cha'],
  ['performance', '表演', 'cha'],
  ['persuasion', '游说', 'cha'],
];

const SKILL_ALIAS: Record<string, readonly [string, string, 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha']> = (() => {
  const m: Record<string, readonly [string, string, 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha']> = {};
  for (const d of SKILL_DEFS) {
    m[d[0]] = d;
    m[d[0].replace(/-/g, ' ')] = d;
    m[d[1]] = d;
  }
  m['特技'] = ['acrobatics', '体操', 'dex'];
  m['求生'] = ['survival', '生存', 'wis'];
  return m;
})();

/** 取技能加值（兼容中英文技能名，缺省回退到对应属性调整值） */
export function skillBonus(v: CombatantView, skill: string, fallbackAbility?: 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha'): number {
  if (v.skill[skill] !== undefined) return v.skill[skill];
  const def = SKILL_ALIAS[skill];
  if (def) {
    const spaceKey = def[0].replace(/-/g, ' ');
    if (v.skill[def[0]] !== undefined) return v.skill[def[0]];
    if (v.skill[spaceKey] !== undefined) return v.skill[spaceKey];
    if (v.skill[def[1]] !== undefined) return v.skill[def[1]];
    if (def[0] === 'survival' && v.skill['求生'] !== undefined) return v.skill['求生'];
    return v.mod[fallbackAbility ?? def[2]];
  }
  return fallbackAbility ? v.mod[fallbackAbility] : 0;
}

/**
 * 这次检定 / 豁免有没有熟练、有没有专精（roll.proficient / roll.expertise）。
 * 人物卡给了熟练表（view.prof）就查表；怪物、手搓的按总值推：总值 ≥ 调整值 + 熟练加值算熟练，≥ 调整值 + 两倍算专精。
 * 攻击检定一律算熟练（引擎不追踪武器熟练）。
 */
export function proficiencyOf(v: CombatantView, kind: string, ability?: string, skill?: string): { proficient: boolean; expertise: boolean } {
  const no = { proficient: false, expertise: false };
  if (kind === 'attack') return { proficient: true, expertise: false };
  const ab = ability as 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha' | undefined;
  if (kind === 'save') {
    if (!ab) return no;
    return { proficient: v.prof ? v.prof.saves.includes(ab) : v.save[ab] >= v.mod[ab] + v.pb, expertise: false };
  }
  if (!skill) return no;
  const def = SKILL_ALIAS[skill];
  const names = def ? [skill, def[0], def[0].replace(/-/g, ' '), def[1]] : [skill];
  if (v.prof) {
    const p = v.prof;
    return { proficient: names.some((n) => p.skills.includes(n)), expertise: names.some((n) => p.expertise.includes(n)) };
  }
  const base = ab ?? def?.[2];
  const total = names.map((n) => v.skill[n]).find((x) => x !== undefined);
  if (total === undefined || !base) return no;
  return { proficient: total >= v.mod[base] + v.pb, expertise: total >= v.mod[base] + 2 * v.pb };
}

/**
 * 2024 荒野形态属性合并（XPHB p.81）：
 * - 保留德鲁伊的 HP、生命骰、智力/感知/魅力、熟练加值、职业特性与语言
 * - 替换为野兽的体型、速度、力量/敏捷/体质、AC、天生攻击、抗性/免疫/易伤
 * - 豁免与技能：保留德鲁伊原有熟练（用德鲁伊 PB + 合并后属性调整值），同时获得野兽的熟练；若野兽面板加值更高则取野兽加值
 * - 能力数据里的 wildShape 规则（rules）：结社形态 AC = max(野兽 AC, 13 + 感知调整值)
 */
export function mergeWildShape(base: CombatantView, form: CombatantView, rules: WildShapeRules = NO_WILD_RULES): CombatantView {
  const score = {
    str: form.score.str,
    dex: form.score.dex,
    con: form.score.con,
    int: base.score.int,
    wis: base.score.wis,
    cha: base.score.cha,
  };
  const mod = {
    str: form.mod.str,
    dex: form.mod.dex,
    con: form.mod.con,
    int: base.mod.int,
    wis: base.mod.wis,
    cha: base.mod.cha,
  };
  const pb = Math.max(base.pb, form.pb);
  const save = { ...base.save };
  for (const a of ['str', 'dex', 'con', 'int', 'wis', 'cha'] as const) {
    const druidExtra = base.save[a] - base.mod[a];
    const formExtra = form.save[a] - form.mod[a];
    const bestExtra = Math.max(druidExtra, formExtra > 0 ? Math.max(formExtra, base.pb) : 0);
    save[a] = Math.max(mod[a] + bestExtra, form.save[a]);
  }
  const skill: Record<string, number> = { ...base.skill, ...form.skill };
  for (const [en, cn, ab] of SKILL_DEFS) {
    const baseRaw = base.skill[en] ?? base.skill[cn];
    const druidExtra = baseRaw !== undefined ? baseRaw - base.mod[ab] : 0;
    const formRaw = form.skill[cn] ?? form.skill[en];
    const formExtra = formRaw !== undefined ? formRaw - form.mod[ab] : 0;
    const bestExtra = Math.max(druidExtra, formRaw !== undefined ? Math.max(formExtra, base.pb) : 0);
    const merged = Math.max(mod[ab] + bestExtra, formRaw ?? -Infinity);
    skill[en] = merged;
    skill[cn] = merged;
  }
  const ac = Math.max(form.ac, ...rules.acFloors.map((f) => f.base + mod[f.ability]));
  const entries = (base.entries || form.entries) ? { ...(base.entries ?? {}), ...(form.entries ?? {}) } : undefined;
  const notes = [...(form.notes ?? []), ...(base.notes ?? [])];

  return {
    ...base,
    size: form.size,
    type: form.type || base.type,
    ac,
    speed: form.speed,
    pb,
    score,
    mod,
    save,
    skill,
    resist: [...new Set([...form.resist])],
    immune: [...new Set([...form.immune])],
    vuln: [...new Set([...form.vuln])],
    conditionImmune: [...new Set([...form.conditionImmune])],
    attacks: [...form.attacks],
    attacksPerAction: form.attacksPerAction,
    sources: [...new Set([...form.sources, ...base.sources])],
    ...(entries ? { entries } : {}),
    ...(notes.length ? { notes } : {}),
  };
}

/* ------------------------------ 有效数值 ------------------------------ */

const viewCache = new WeakMap<Tx, Map<Id, { ver: number; posSig: string; view: CombatantView }>>();
const computing = new Set<string>();

interface AuraSourceEntry {
  holder: Id;
  side: Combatant['side'];
  aura: Aura;
  from: string;
  hasStatics: boolean;
}

/** 按事务缓存当前所有存活参与者的灵光列表，随 viewVer 失效，避免无灵光时全员递归级联扫描 */
const auraCache = new WeakMap<Tx, { ver: number; list: AuraSourceEntry[]; staticHolders: Id[] }>();

function allActiveAuras(tx: Tx): { ver: number; list: AuraSourceEntry[]; staticHolders: Id[] } {
  const ver = viewVersionOf(tx.state);
  const hit = auraCache.get(tx);
  if (hit && hit.ver === ver) return hit;

  // 单趟汇总存在未压制效应的参与者与其变形覆盖，避免对无效应者反复扫全表
  const activeBearers = new Set<Id>();
  const formByBearer = new Map<Id, { seq: number; form: CombatantView }>();
  for (const e of Object.values(tx.state.effects)) {
    if (e.suppressed) continue;
    activeBearers.add(e.bearer);
    if (e.form) {
      const prev = formByBearer.get(e.bearer);
      if (!prev || e.appliedSeq < prev.seq) formByBearer.set(e.bearer, { seq: e.appliedSeq, form: e.form });
    }
  }

  const list: AuraSourceEntry[] = [];
  const staticHolderSet = new Set<Id>();
  for (const [holder, hc] of Object.entries(tx.state.combatants)) {
    if (hc.live.dead) continue;
    const grants = tx.state.grants?.[holder];
    const form = formByBearer.get(holder)?.form;
    const seen = new Set<string>();
    const checkKey = (k: string) => {
      if (seen.has(k)) return;
      seen.add(k);
      const e = grants?.[k]?.entry ?? tx.rules.entry(k) ?? form?.entries?.[k] ?? hc.base.entries?.[k];
      if (live(e) && e.auras?.length) {
        for (const aura of e.auras) {
          const hasStatics = !!aura.grant.statics?.length;
          list.push({ holder, side: hc.side, aura, from: k, hasStatics });
          if (hasStatics) staticHolderSet.add(holder);
        }
      }
    };
    if (form) for (const k of form.sources) checkKey(k);
    for (const k of hc.base.sources) checkKey(k);
    if (grants) for (const k of Object.keys(grants)) checkKey(k);

    if (activeBearers.has(holder)) {
      for (const at of activeTemplates(tx, holder)) {
        if (at.tpl.aura) {
          const hasStatics = !!at.tpl.aura.grant.statics?.length;
          list.push({ holder, side: hc.side, aura: at.tpl.aura, from: at.key, hasStatics });
          if (hasStatics) staticHolderSet.add(holder);
        }
      }
    }
  }

  const res = { ver, list, staticHolders: [...staticHolderSet] };
  auraCache.set(tx, res);
  return res;
}

/** 存在带静态修正的灵光时，为当前参与者与灵光持有者生成轻量坐标指纹，防止移动中途（moved 事件前）命中过期缓存 */
function posSigOf(tx: Tx, id: Id, staticHolders: Id[]): string {
  if (!staticHolders.length) return '';
  const pos = tx.pos;
  if (!pos) return '';
  const p = pos[id];
  let sig = p ? `${p.x},${p.y},${p.z ?? 0}` : '-';
  for (const h of staticHolders) {
    const hp = pos[h];
    sig += hp ? `|${hp.x},${hp.y},${hp.z ?? 0}` : '|-';
  }
  return sig;
}

/* ---- 条目 / 灵光：从 collect.ts 挪过来（effectiveView 要用灵光授予的静态修正） ---- */

/** 条目的动态声明是否生效（`automation: 'manual'` = 这一条由人裁定，引擎不碰） */
export const live = (e: Entry | undefined): e is Entry => !!e && e.automation !== 'manual';

/** 一个人的能力里写的荒野形态规则（条目的 wildShape）合在一起：AC 下限（取高）、变形期间能施展的法术 */
export interface WildShapeRules { acFloors: Array<{ base: number; ability: Ability }>; spells: Set<string> | 'all'; crDivisor?: number; tempHpMult?: number }
const NO_WILD_RULES: WildShapeRules = { acFloors: [], spells: new Set() };

/**
 * 只看这个人自带的能力（规则书 + 他自带的条目），不看效应和临时授予：
 * 合并变形数据时还在算 effectiveView，这里不能再回头调它。
 */
export function wildShapeRules(tx: Pick<Tx, 'rules'>, base: CombatantView): WildShapeRules {
  const out: WildShapeRules = { acFloors: [], spells: new Set() };
  for (const key of base.sources) {
    const w = (tx.rules.entry(key) ?? base.entries?.[key])?.wildShape;
    if (!w) continue;
    if (w.crDivisor) out.crDivisor = Math.min(out.crDivisor ?? Infinity, w.crDivisor);
    if (w.tempHpMult) out.tempHpMult = Math.max(out.tempHpMult ?? 1, w.tempHpMult);
    if (w.acBase !== undefined) out.acFloors.push({ base: w.acBase, ability: w.acAbility ?? 'wis' });
    if (w.spells === 'all') out.spells = 'all';
    else if (w.spells && out.spells !== 'all') for (const n of w.spells) out.spells.add(n);
  }
  return out;
}

/** 某个参与者身上的条目：临时授予的优先（覆盖），然后是规则书，最后是他自带的（怪物数据卡、自动生成的物品动作） */
export function entryOf(tx: Tx, id: Id, key: string): Entry | undefined {
  return tx.state.grants?.[id]?.[key]?.entry ?? tx.rules.entry(key) ?? effectiveView(tx, id).entries?.[key];
}

export interface AuraHit { aura: Aura; holder: Id; from: string }

/** 所有「可能覆盖到 who」的灵光（阵营与自身规则已经过滤；距离留给 auraGate / effectiveView 判断） */
export function aurasCovering(tx: Tx, who: Id): AuraHit[] {
  const out: AuraHit[] = [];
  const whoC = tx.state.combatants[who];
  if (!whoC) return out;
  const { list } = allActiveAuras(tx);
  if (!list.length) return out;
  for (const item of list) {
    if (item.holder === who && !item.aura.includeSelf) continue;
    const ally = item.side === whoC.side;
    if (item.aura.affects === 'allies' && !ally) continue;
    if (item.aura.affects === 'enemies' && ally) continue;
    out.push({ aura: item.aura, holder: item.holder, from: item.from });
  }
  return out;
}

/** 灵光半径：可以写表达式（`cond(self.levelOf('圣武士') >= 18, 30, 10)`），按灵光主人算 */
export function auraRadius(tx: Tx, aura: Aura, holder: Id): number {
  if (typeof aura.radius === 'number') return aura.radius;
  const r = runInt(aura.radius, makeEnv(tx, { self: holder }));
  return r instanceof Unknown ? 0 : r;
}

/** 灵光门槛：灵光主人满足 requires，且 who 在范围内（无地图 → 问，按回合记住） */
export function auraGate(tx: Tx, gate: { aura: Aura; holder: Id }, who: Id): boolean | Unknown {
  const { aura, holder } = gate;
  if (aura.requires !== undefined) {
    const r = runBool(aura.requires, makeEnv(tx, { self: holder }));
    if (r === false) return false;
    if (r instanceof Unknown) return r;
  }
  if (holder === who) return true;
  const d = tx.spatial?.distance(holder, who);
  const radius = auraRadius(tx, aura, holder);
  if (typeof d === 'number') return d <= radius;
  const q: Question = {
    id: `aura:${holder}:${aura.id}:${who}`,
    text: `${nameOf(tx, who)} 在 ${nameOf(tx, holder)} 的灵光（${radius} 尺）范围内吗？`,
    subjects: [holder, who],
    scope: 'turn',
  };
  const a = tx.answerOf(q.id);
  return a !== undefined ? a : new Unknown([q]);
}

/** 伤害文本（'1d8 + 3'）末尾的定值加 d */
function addFlat(dmg: string, d: number): string {
  if (!d) return dmg;
  const m = /\s*([+-])\s*(\d+)\s*$/.exec(dmg);
  const cur = m ? (m[1] === '-' ? -1 : 1) * Number(m[2]) : 0;
  const head = m ? dmg.slice(0, m.index) : dmg;
  const n = cur + d;
  return n === 0 ? head : `${head} ${n > 0 ? '+' : '-'} ${Math.abs(n)}`;
}

/** 效应变出来的临时武器 → 一行攻击（见 types.ts 的 TempWeapon）；骰子算不出来（问号）就先不列 */
function tempWeaponRow(tx: Tx, id: Id, v: CombatantView, w: TempWeapon, effect: ActiveEffect): AttackRow | null {
  const env = makeEnv(tx, { self: id, source: effect.source, effect });
  const ability: Ability = w.ability === 'spell' ? (v.spell?.ability ?? 'str')
    : w.ability === 'finesse' ? (v.mod.dex >= v.mod.str ? 'dex' : 'str')
    : w.ability ?? 'str';
  const dice = run(w.dice, env);
  if (dice instanceof Unknown || dice == null) return null;
  let bonus = v.pb + v.mod[ability];
  if (w.bonus !== undefined) { const b = runInt(w.bonus, env); if (!(b instanceof Unknown)) bonus = b; }
  const melee = w.melee ?? !w.ranged;
  return {
    id: `temp:${effect.id}:${w.id ?? w.name}`,
    name: w.name, bonus, damage: addFlat(String(dice), v.mod[ability]), damageType: normType(w.damageType),
    melee, ranged: !!w.ranged, finesse: w.ability === 'finesse' || !!w.props?.includes('灵巧'), ability,
    ...(w.range ? { range: w.range } : {}), ...(w.long ? { long: w.long } : {}),
    ...(w.props?.length ? { props: w.props } : {}), ...(w.extra?.length ? { extra: w.extra } : {}),
    magic: w.magic ?? true, held: true,
  };
}

/** 把效应的 weaponMods 叠到一行攻击上（见 types.ts 的 WeaponMod） */
function moddedWeapon(tx: Tx, id: Id, v: CombatantView, row: AttackRow, list: Array<{ m: WeaponMod; effect: ActiveEffect }>): AttackRow {
  let r = row;
  for (const { m, effect } of list) {
    const env = makeEnv(tx, { self: id, source: effect.source, effect });
    if (m.weapon !== undefined) {
      let w: string = m.weapon;
      if (/^[a-z]+\./.test(w)) {
        const x = run(w, env);
        if (x instanceof Unknown || x == null) continue;
        w = String(x);
      }
      w = w.replace(/^weapon:/, '');
      if (r.id !== w && r.name !== w) continue;
    }
    if (m.melee !== undefined && r.melee !== m.melee) continue;
    if (m.ranged !== undefined && r.ranged !== m.ranged) continue;
    if (m.names && !m.names.some((n) => r.name.includes(n))) continue;
    const num = (e: string | number | boolean) => { const x = runInt(e, env); return x instanceof Unknown ? 0 : x; };
    let bonus = r.bonus;
    let damage = r.damage;
    let ability = r.ability;
    if (m.ability) {
      const nb = m.ability === 'spell' ? v.spell?.ability : m.ability;
      if (nb && nb !== r.ability) {
        const d = v.mod[nb] - v.mod[r.ability];
        bonus += d;
        damage = addFlat(damage, d);
        ability = nb;
      }
    }
    const all = m.bonus !== undefined ? num(m.bonus) : 0;
    bonus += all + (m.attackBonus !== undefined ? num(m.attackBonus) : 0);
    damage = addFlat(damage, all + (m.damageBonus !== undefined ? num(m.damageBonus) : 0));
    if (m.die !== undefined) {
      const d = run(m.die, env);
      if (!(d instanceof Unknown) && d != null) damage = damage.replace(/\d*d\d+/i, String(d));
    }
    r = {
      ...r, bonus, damage, ability,
      ...(m.damageType ? { damageType: normType(m.damageType) } : {}),
      ...(m.extra?.length ? { extra: [...(r.extra ?? []), ...m.extra] } : {}),
      ...(m.magic || all > 0 ? { magic: true } : {}),
    };
  }
  return r;
}

/**
 * 基础 view + 荒野形态变形覆盖 + 生效效应的 statics。
 * ⚠️ statics 里的表达式可能引用 `self.ac` 这种依赖 view 的东西 —— 计算期间再取 view 时返回基础（或变形后基础）view，避免无限递归。
 */
export function effectiveView(tx: Tx, id: Id): CombatantView {
  const c = tx.state.combatants[id];
  if (!c) throw new Error(`没有参与者 ${id}`);
  if (computing.has(id)) {
    const formEffect = effectsOf(tx, id).find((e) => !e.suppressed && e.form);
    return formEffect?.form ? mergeWildShape(c.base, formEffect.form, wildShapeRules(tx, c.base)) : c.base;
  }
  const auras = allActiveAuras(tx);
  const ver = auras.ver;
  const posSig = posSigOf(tx, id, auras.staticHolders);
  let cache = viewCache.get(tx);
  if (!cache) viewCache.set(tx, (cache = new Map()));
  const hit = cache.get(id);
  if (hit && hit.ver === ver && hit.posSig === posSig) return hit.view;

  const formEffect = effectsOf(tx, id).find((e) => !e.suppressed && e.form);
  const startView = formEffect?.form ? mergeWildShape(c.base, formEffect.form, wildShapeRules(tx, c.base)) : c.base;

  computing.add(id);
  try {
    const v: CombatantView = {
      ...startView,
      resist: [...startView.resist],
      immune: [...startView.immune],
      vuln: [...startView.vuln],
      conditionImmune: [...startView.conditionImmune],
    };
    // 战斗中拔出 / 收起过的武器
    const wield = c.live.wield;
    if (wield && Object.keys(wield).length) v.attacks = v.attacks.map((a) => (a.id in wield ? { ...a, held: wield[a.id] } : a));
    // 一次性收集当前生效模板，供临时武器 / 武器修正 / 静态修正三处复用
    const active = activeTemplates(tx, id);
    // 凭空变出来的武器（幽影刃）：先加行，下面的 weaponMods 对它也生效
    for (const a of active) {
      for (const w of a.tpl.weaponAdds ?? []) {
        const row = tempWeaponRow(tx, id, v, w, a.effect);
        if (row) v.attacks = [...v.attacks, row];
      }
    }
    // 临时改武器（魔化武器、橡棍术、元素武器）
    const wmods = active.flatMap((a) => (a.tpl.weaponMods ?? []).map((m) => ({ m, effect: a.effect })));
    if (wmods.length) v.attacks = v.attacks.map((row) => moddedWeapon(tx, id, v, row, wmods));
    let acBonus = 0;
    let dcBonus = 0;
    let speedBonus = 0;
    let hpMaxBonus = 0;
    let speedSet: number | null = null;
    let resistAll = false;
    /** 临时属性覆写（set 取后者，bonus 累加） */
    const scoreSet: Partial<Record<Ability, number>> = {};
    const scoreBonus: Partial<Record<Ability, number>> = {};
    /** 失去的抗性（元素灾厄）：最后从抗性里去掉，盖过别的效应给的 */
    const lose = new Set<string>();
    /** 把一批静态修正并进 v（效应模板和灵光共用同一套解释） */
    const applyStatics = (list: StaticMod[] | undefined, source: Id | null, effect: ActiveEffect | undefined) => {
      const num = (e: string | number | boolean) => {
        const r = runInt(e, makeEnv(tx, { self: id, source, effect }));
        return r instanceof Unknown ? 0 : r;
      };
      // 抗性 / 免疫 / 易伤的类型可以写表达式（`effect.state.type`：施加时选的伤害类型），其余是字面类型名
      const types = (vs: string[]) => vs.map((x) => {
        if (!/^[a-z]+\./.test(x)) return x;
        const r = run(x, makeEnv(tx, { self: id, source, effect }));
        return r instanceof Unknown || r == null ? '' : normType(String(r));
      }).filter(Boolean);
      for (const m of list ?? []) {
        switch (m.kind) {
          case 'ac': acBonus += num(m.bonus); break;
          case 'spellDc': dcBonus += num(m.bonus); break;
          case 'speed': speedBonus += num(m.bonus); break;
          case 'hpMax': hpMaxBonus += num(m.bonus); break;
          case 'speedSet': speedSet = speedSet === null ? m.value : Math.min(speedSet, m.value); break;
          case 'abilityScore':
            if (m.set !== undefined) scoreSet[m.ability] = m.set;
            if (m.bonus !== undefined) scoreBonus[m.ability] = (scoreBonus[m.ability] ?? 0) + num(m.bonus);
            break;
          case 'resist': v.resist.push(...types(m.values)); break;
          case 'resistAll': resistAll = true; break;
          case 'immune': v.immune.push(...types(m.values)); break;
          case 'vuln': v.vuln.push(...types(m.values)); break;
          case 'conditionImmune': v.conditionImmune.push(...m.values); break;
          case 'loseResist': for (const t of types(m.values)) lose.add(t); break;
        }
      }
    };
    for (const at of active) applyStatics(at.tpl.statics, at.effect.source, at.effect);
    // 灵光授予的静态修正（净化灵光的毒素抗性、勇气灵光的免疫恐慌）：仅在存在带静态修正的灵光时遍历
    if (auras.staticHolders.length) {
      for (const item of auras.list) {
        if (!item.hasStatics) continue;
        if (item.holder === id && !item.aura.includeSelf) continue;
        const ally = item.side === c.side;
        if (item.aura.affects === 'allies' && !ally) continue;
        if (item.aura.affects === 'enemies' && ally) continue;
        if (item.aura.requires !== undefined && runBool(item.aura.requires, makeEnv(tx, { self: item.holder })) === false) continue;
        if (item.holder !== id) {
          const d = tx.spatial?.distance(item.holder, id);
          if (typeof d === 'number' && d > auraRadius(tx, item.aura, item.holder)) continue;
        }
        applyStatics(item.aura.grant.statics, item.holder, undefined);
      }
    }
    if (Object.keys(scoreSet).length || Object.keys(scoreBonus).length) {
      v.score = { ...v.score };
      v.mod = { ...v.mod };
      v.save = { ...v.save };
      v.skill = { ...v.skill };
      for (const ab of ['str', 'dex', 'con', 'int', 'wis', 'cha'] as const) {
        if (scoreSet[ab] === undefined && !scoreBonus[ab]) continue;
        const oldMod = v.mod[ab];
        const nextScore = Math.max(1, Math.min(30, (scoreSet[ab] ?? v.score[ab]) + (scoreBonus[ab] ?? 0)));
        const nextMod = Math.floor((nextScore - 10) / 2);
        const diff = nextMod - oldMod;
        v.score[ab] = nextScore;
        v.mod[ab] = nextMod;
        if (diff) {
          v.save[ab] += diff;
          for (const [en, cn, sab] of SKILL_DEFS) {
            if (sab !== ab) continue;
            if (v.skill[en] !== undefined) v.skill[en] += diff;
            if (v.skill[cn] !== undefined) v.skill[cn] += diff;
            if (en === 'survival' && v.skill['求生'] !== undefined) v.skill['求生'] += diff;
          }
        }
      }
    }
    v.ac += acBonus;
    if (hpMaxBonus) v.hpMax = Math.max(1, v.hpMax + hpMaxBonus);
    if (v.spell && dcBonus) v.spell = { ...v.spell, dc: v.spell.dc + dcBonus };
    // 「速度变为 0，且无法被增加」：设定值优先于一切加值
    v.speed = speedSet !== null ? speedSet : Math.max(0, v.speed + speedBonus);
    if (resistAll) v.resist.push('*');
    v.resist = [...new Set(v.resist)].filter((t) => !lose.has(normType(t)) && !lose.has(t));
    v.immune = [...new Set(v.immune)];
    v.vuln = [...new Set(v.vuln)];
    v.conditionImmune = [...new Set(v.conditionImmune)];
    // 临时授予的条目（临时动作）并进 view：动作栏按 sources 列动作，所以键也要进 sources
    const grants = tx.state.grants?.[id];
    if (grants && Object.keys(grants).length) {
      v.entries = { ...(v.entries ?? {}) };
      for (const [key, g] of Object.entries(grants)) v.entries[key] = g.entry;
      v.sources = [...v.sources, ...Object.keys(grants).filter((k) => !v.sources.includes(k))];
    }
    // 指定法术的免法术位施放（魔法学徒等）：动态生成专属免位动作，消耗指定资源、不占每回合 1 法术位上限
    if (v.freeSpells?.length) {
      for (const fs of v.freeSpells) {
        const key = `free:${fs.resource}:${fs.spell}`;
        const built = freeSpellEntry(tx, fs.spell, fs.resource, fs.label ?? '免费', v.entries?.[fs.spell]);
        if (!built) continue;
        v.entries = { ...(v.entries ?? {}), [key]: built };
        if (!v.sources.includes(key)) v.sources = [...v.sources, key];
      }
    }
    // 条目自己声明的次数池（`resources: [{ id, name, formula, recovery }]`，和人物卡那边同一个写法）也进战斗：
    // 不然 `cost: [{ resource: '<id>' }]` 会被判成「没有这个资源」（上限算不出来的先不登记）
    for (const key of v.sources ?? []) {
      const e = (tx.rules.entry(key) ?? v.entries?.[key]) as { resources?: Array<{ id?: unknown; name?: unknown; formula?: unknown }> } | undefined;
      for (const r of e?.resources ?? []) {
        if (!r || typeof r.id !== 'string' || r.id in v.resources) continue;
        let max = 0;
        if (r.formula !== undefined) {
          const got = runInt(r.formula as never, makeEnv(tx, { self: id }));
          if (got instanceof Unknown) continue;
          max = Math.max(0, got);
        }
        v.resources = { ...v.resources, [r.id]: max };
        if (typeof r.name === 'string') v.resourceNames = { ...(v.resourceNames ?? {}), [r.id]: r.name };
      }
    }
    cache.set(id, { ver, posSig, view: v });
    return v;
  } finally {
    computing.delete(id);
  }
}

/* ------------------------------ 施加 / 结束 ------------------------------ */

export interface ApplyOpts {
  bearer: Id;
  source: Id | null;
  /** 模板引用（见 RuleBook.resolveTemplate）；与 inline 二选一 */
  ref?: string;
  inline?: EffectTemplate;
  /** inline 效应的键（缺省 `inline:<名>`） */
  key?: string;
  name?: string;
  baseKey: string;
  duration?: Duration;
  link?: EffectId | null;
  potency?: number;
  state?: Record<string, unknown>;
  snap?: Record<string, unknown>;
  /** 荒野形态 / 变形覆盖的野兽数据 */
  form?: CombatantView;
  origin: ActiveEffect['origin'];
  cause: number | null;
  /** 待在这个区域里才有：离开 / 区域消失时结束 */
  zone?: string;
}

/** 施加效应。被状态免疫挡住时返回 null（并发一条事件说明原因，不静默） */
export function applyEffect(tx: Tx, o: ApplyOpts): ActiveEffect | null {
  let key: string;
  let tpl: EffectTemplate;
  if (o.inline) {
    tpl = o.inline;
    key = o.key ?? `inline:${o.name ?? tpl.name ?? '效应'}`;
  } else {
    const r = o.ref ? tx.rules.resolveTemplate(o.ref, o.baseKey) : null;
    if (!r) throw new Error(`找不到效应模板「${o.ref}」（相对于 ${o.baseKey}）`);
    key = r.key;
    tpl = r.tpl;
  }
  const baseName = o.name ?? tplName(key, tpl);
  const name = o.form && !o.name ? `${baseName}（${o.form.name}）` : baseName;
  const bearer = tx.state.combatants[o.bearer];
  if (!bearer) throw new Error(`没有参与者 ${o.bearer}`);

  if ((tpl.tags ?? []).includes('condition') && effectiveView(tx, o.bearer).conditionImmune.includes(baseName)) {
    tx.emit('effectBlocked', { bearer: o.bearer, key, name, reason: `${bearer.name} 免疫「${baseName}」状态` }, o.cause);
    return null;
  }

  // 力竭这种按等级累加的：已有就升一级
  if (tpl.stack === 'level') {
    const prev = effectsOf(tx, o.bearer).find((e) => e.key === key);
    if (prev) {
      const level = Number(prev.state.level ?? 1) + 1;
      tx.emit('effectUpdated', { id: prev.id, patch: { state: { ...prev.state, level } } }, o.cause);
      const seq = tx.emit('effectLevel', { bearer: o.bearer, key, name, level }, o.cause);
      if (tpl.deathAtLevel && level >= tpl.deathAtLevel) kill(tx, o.bearer, `${name}达到 ${level} 级`, seq);
      return tx.state.effects[prev.id];
    }
  }

  // 状态（condition）不会叠：反复施加同一条状态（区域每回合触发、同一道法术再施展）算**刷新**——
  // 先结束旧的那份，再挂新的。非状态效应照旧可以共存（祝福术叠两份：取最近的，见 golden #12）；
  // 形态换装时旧形态一定要退场。
  const isForm = !!o.form || (tpl.tags ?? []).includes('wildshape');
  const isCondition = (tpl.tags ?? []).includes('condition');
  for (const prev of effectsOf(tx, o.bearer)) {
    const prevForm = !!prev.form || (prev.tags ?? []).includes('wildshape');
    if (isForm && prevForm) endEffect(tx, prev.id, '换入新形态', o.cause);
    else if (isCondition && prev.key === key) endEffect(tx, prev.id, `${name} 再次生效（刷新）`, o.cause);
  }

  const round = tx.state.round;
  const effect: ActiveEffect = {
    id: tx.nextId('e'),
    key,
    name,
    inline: o.inline ? structuredClone(o.inline) : undefined,
    bearer: o.bearer,
    source: o.source,
    origin: o.origin,
    appliedSeq: tx.state.seq + 1,
    duration: structuredClone(o.duration ?? tpl.duration ?? { manual: true }),
    timing: { tickOf: round === null ? null : tx.state.order[tx.state.turnIndex] ?? null, ticks: 0, untilCount: 0 },
    link: o.link ? { concentration: o.link } : null,
    snap: o.snap ?? {},
    stackKey: tpl.stackKey ?? key,
    potency: o.potency ?? 0,
    suppressed: false,
    state: { ...(tpl.stack === 'level' ? { level: 1 } : {}), ...(o.state ?? {}) },
    tags: tpl.tags ?? [],
    form: o.form ? structuredClone(o.form) : undefined,
  };
  if (o.zone) effect.zone = o.zone;
  if (effect.inline === undefined) delete effect.inline;
  if (effect.form === undefined) delete effect.form;
  const seq = tx.emit('effectApplied', { effect, bearer: o.bearer, key, name, source: o.source }, o.cause);
  restack(tx, o.bearer, seq);

  // 失能（含隐含的）会打断专注；狂暴这类「无法专注」的效应也是
  const chain = activeTemplates(tx, o.bearer).filter((a) => a.effect.id === effect.id);
  if (chain.some((a) => a.tpl.flags?.breaksConcentration || a.tpl.flags?.cannot?.includes('concentrate'))) {
    endConcentration(tx, o.bearer, `陷入「${name}」`, seq);
  }
  if (tpl.onApply?.length) {
    runNodes(tx, tpl.onApply, {
      self: o.bearer, source: o.source, targets: [o.bearer], target: o.bearer,
      entryKey: key, actionName: name, cause: seq, locals: {}, effectId: effect.id,
    });
  }
  // 挂上了：开 effectApplied 窗口（承受者 = 得到效应的人，发起者 = 效应来源）——「陷入失能时」这类能力挂在这里。
  // 专注本身、已经被 onApply 摘掉的不开；窗口里的能力又挂效应会再开窗口，套得太深就停（防止数据写出死循环）。
  const depth = applyDepth.get(tx) ?? 0;
  if (key !== CONC_KEY && tx.state.effects[effect.id] && depth < 3) {
    applyDepth.set(tx, depth + 1);
    try {
      fireWindow(tx, {
        event: 'effectApplied', window: 'after', actor: o.source ?? undefined, target: o.bearer,
        scope: { event: { id: effect.id, key, name, bearer: o.bearer, source: o.source, conditions: chain.filter((a) => a.tpl.tags?.includes('condition')).map((a) => tplName(a.key, a.tpl)) } },
        cause: seq,
      });
    } finally {
      applyDepth.set(tx, depth);
    }
  }
  return tx.state.effects[effect.id] ?? null;
}

export function endEffect(tx: Tx, id: EffectId, reason: string, cause: number | null): void {
  const e = tx.state.effects[id];
  if (!e) return;
  const tpl = templateOf(tx, e);
  const seq = tx.emit('effectEnded', { id, key: e.key, name: e.name, bearer: e.bearer, reason }, cause);
  if (e.key === CONC_KEY) {
    for (const linked of Object.values(tx.state.effects).filter((x) => x.link?.concentration === id)) {
      endEffect(tx, linked.id, `专注结束（${e.name}）`, seq);
    }
    zonesOfConcentration(tx, id, seq);
  } else {
    // 区域的 withEffect：不靠专注的光环随这个效应一起消失
    zonesOfConcentration(tx, id, seq, `「${e.name}」结束`);
  }
  // 注意：反过来**不**自动结束专注 —— 多目标法术里一个目标摆脱了不代表整个法术结束
  // （golden #4 定身类人就靠这个）。要让整道法术结束，数据里写 `{ kind: 'endConcentration' }`。
  // 随该效应（如召唤法术专注）存续的召唤物一并退场
  for (const c of Object.values(tx.state.combatants)) {
    if (c.linkEffect === id) {
      tx.emit('note', { text: `${c.name} 随「${e.name}」结束而消失`, owner: e.bearer }, seq);
      tx.emit('combatantRemoved', { id: c.id }, seq);
    }
  }
  restack(tx, e.bearer, seq);
  if (tpl?.onEnd?.length && tx.state.combatants[e.bearer]) {
    runNodes(tx, tpl.onEnd, {
      self: e.bearer, source: e.source, targets: [e.bearer], target: e.bearer,
      entryKey: e.key, actionName: e.name, cause: seq, locals: {},
    });
  }
}

/**
 * 叠加（2024：同一效应不叠加，取最强的；一样强取最近的）。
 * 其余的标记为被压制 —— **不删除**，持续时间照走，强的那个结束后自动接上。
 */
export function restack(tx: Tx, bearer: Id, cause: number | null): void {
  const groups = new Map<string, ActiveEffect[]>();
  for (const e of effectsOf(tx, bearer)) {
    const g = groups.get(e.stackKey) ?? [];
    g.push(e);
    groups.set(e.stackKey, g);
  }
  for (const list of groups.values()) {
    const winner = list.reduce((w, e) => (e.potency > w.potency || (e.potency === w.potency && e.appliedSeq > w.appliedSeq) ? e : w));
    for (const e of list) {
      const want = e !== winner;
      if (e.suppressed !== want) {
        tx.emit('effectUpdated', { id: e.id, patch: { suppressed: want } }, cause);
        tx.emit(want ? 'effectSuppressed' : 'effectResumed', { id: e.id, name: e.name, bearer }, cause);
      }
    }
  }
}

/* ------------------------------ 专注 ------------------------------ */

export function concentrationOf(tx: Tx, id: Id): ActiveEffect | undefined {
  return effectsOf(tx, id).find((e) => e.key === CONC_KEY);
}

export function endConcentration(tx: Tx, id: Id, reason: string, cause: number | null): void {
  const c = concentrationOf(tx, id);
  if (c) endEffect(tx, c.id, reason, cause);
}

export function startConcentration(tx: Tx, caster: Id, name: string, duration: Duration, origin: string, cause: number | null): ActiveEffect {
  endConcentration(tx, caster, `开始专注「${name}」`, cause);
  const grants = concentrationGrants(entryOf(tx, caster, origin), origin);
  const e = applyEffect(tx, {
    bearer: caster, source: caster, inline: { name, tags: ['concentration'], ...(grants.length ? { grants } : {}) }, key: CONC_KEY, name,
    baseKey: origin, duration, origin: { kind: 'spell', ref: origin }, cause,
  });
  if (!e) throw new Error('专注效应施加失败');
  return e;
}

/**
 * 专注效应 = 「正在施这道法术」的状态：施法者专注期间能用这道法术的后续动作（移动匕首之云、移动月华之光……）。
 * 后续动作 = 排在施法动作后面、不是时机触发、不花法术位的；已经由条目里某个效应模板 grants 出去的不算（龙息术的喷吐给盟友）。
 */
export function concentrationGrants(entry: Entry | undefined, key: string): string[] {
  const acts = entry?.actions ?? [];
  const given = new Set(Object.values(entry?.effects ?? {}).flatMap((t) => t.grants ?? []).map((g) => (g.includes('#') ? g : `${key}#${g}`)));
  return acts.slice(1)
    .filter((a) => !a.trigger && !(a.cost ?? []).some((k) => 'slot' in k))
    .map((a) => `${key}#${a.id}`)
    .filter((r) => !given.has(r));
}

/** 这个人身上的效应现在给了哪些动作（全引用，去重）；被压制的不算 */
export function grantedActions(tx: Tx, id: Id): string[] {
  const out = new Set<string>();
  for (const a of activeTemplates(tx, id)) {
    // 专注效应的 grants 写的是全引用；模板里写短 id 的，按模板所在条目补全
    for (const g of a.tpl.grants ?? []) out.add(g.includes('#') ? g : `${entryKeyOf(a.key)}#${g}`);
  }
  return [...out];
}

/* ------------------------------ endsOn ------------------------------ */

/** 事件发出后：检查有没有效应因为这件事结束（隐形术：攻击或施法时结束；削弱：下一次攻击检定后结束） */
export function checkEndsOn(tx: Tx, ev: GameEvent): void {
  // effectEnded 也要看：「狂暴结束时形态也结束」这类 endsOn（结束了的效应已经从状态里删掉，不会自己匹配自己；连锁结束有 postEmit 的深度上限）
  if (ev.type === 'effectUpdated' || ev.type === 'effectSuppressed' || ev.type === 'effectResumed') return;
  for (const e of Object.values(tx.state.effects)) {
    const conds = e.duration.endsOn;
    if (!conds?.length || !tx.state.effects[e.id]) continue;
    for (const c of conds) {
      if (c.event !== ev.type) continue;
      let hit = true;
      if (c.when !== undefined) {
        try {
          const env = makeEnv(tx, { self: e.bearer, source: e.source, event: ev.payload, effect: e });
          const r = runBool(c.when, env);
          hit = r === true;
        } catch (err) {
          tx.emit('ruleError', { where: `效应「${e.name}」的结束条件`, message: (err as Error).message }, ev.seq);
          hit = false;
        }
      }
      if (hit) {
        endEffect(tx, e.id, `结束条件：${c.event}`, ev.seq);
        break;
      }
    }
  }
}


/** 这个效应算不算「cond」状态（它自己就是，或者隐含了它）：removeEffect 的 match.implies 用 */
export function effectImplies(tx: Tx, e: ActiveEffect, cond: string): boolean {
  if (e.name === cond) return true;
  const tpl = templateOf(tx, e);
  return !!tpl && conditionsOfTemplate(tx, e.key, tpl).includes(cond);
}
