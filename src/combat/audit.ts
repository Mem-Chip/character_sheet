import { T, checkExpr, type ExprSrc, type Ty } from '../expr';
import type { RuleBook } from './rulebook';
import { scopeDef, type ScopeKind } from './scope';
import type { Action, EffectTemplate, Entry, Node, RollMod, Trigger } from './types';

/**
 * 规则数据审计（COMBAT-DESIGN §十二）：数据进库之前、房规保存之前都跑一遍。
 *
 * 查的是「写下去了但不会按预期生效」的那一类问题 —— 原项目里这类问题的表现
 * 永远是「静默算错」，只能靠人肉发现：
 *   - 表达式拼错名字 / 类型不对 / 用了当前作用域里没有的东西；
 *   - 效应模板引用、隐含状态引用指向不存在的条目；
 *   - 触发器挂在引擎从不发出的事件上（声明了，永远不触发）；
 *   - 同一个效应在 statics 和 rollMods 里改同一个量（双计）。
 */

/** 引擎会打开窗口的事件（触发器只能挂这些） */
export const WINDOW_EVENTS = new Set([
  'turnStarted', 'turnEnded', 'initiativeRolled', 'spellCast', 'd20Rolled', 'attackHit', 'attackMissed',
  'saveForced', 'saveSucceeded', 'saveFailed', 'damageIncoming', 'damageTaken', 'reducedTo0', 'restCompleted', 'leftReach', 'actionDone',
  'enteredReach', 'moved', 'summoned', 'effectApplied', 'healIncoming', 'tempHpIncoming', 'healed', 'stabilized',
]);

/** 引擎会发出的事件（endsOn 能监听的） */
export const EMITTED_EVENTS = new Set([
  ...WINDOW_EVENTS,
  'actionUsed', 'damageApplied', 'damageRolled', 'healed', 'tempHpGained',
  'effectApplied', 'effectEnded', 'turnEnding', 'roundStarted', 'combatStarted', 'combatEnded', 'died', 'timeAdvanced',
  'moved', 'zoneHit', 'zoneMarked', 'entryGranted', 'entryRevoked',
]);

const NODE_KINDS = new Set([
  'attack', 'save', 'check', 'damage', 'addDamage', 'heal', 'tempHp', 'applyEffect', 'removeEffect', 'extendEffect', 'endConcentration', 'grantAction', 'removeGrant', 'castFrom', 'modifyCast',
  'resource', 'economy', 'choose', 'if', 'forEach', 'repeat', 'move', 'note', 'number', 'modify', 'zone', 'moveZone', 'summon',
  'mark', 'runBranch', 'refund', 'restore', 'chooseTargets', 'allocate', 'retype', 'trimDamage', 'repeatAction', 'contest', 'reveal', 'transferEffect', 'hitDie', 'table', 'restoreSlot', 'stabilize',
]);
const ROLL_OPS = new Set(['adv', 'disadv', 'noAdv', 'add', 'addDice', 'autoFail', 'autoSucceed', 'critRange', 'autoCritOnHit', 'minD20', 'minDie', 'targetAdd', 'maxDice', 'dieSize', 'ignoreCover']);
const MODIFY_OPS = new Set(['reroll', 'addToRoll', 'setD20', 'reduceDamage', 'halveDamage', 'doubleDamage', 'setHp', 'cancel', 'evasion', 'succeed', 'redirect', 'absorb', 'clearAdv', 'cancelUnlessSave', 'unlessSave', 'setDc', 'setAttackBonus', 'setDamageType', 'rerollDamage', 'adv', 'disadv']);
const STATIC_KINDS = new Set(['ac', 'speed', 'hpMax', 'speedSet', 'spellDc', 'abilityScore', 'resist', 'resistAll', 'immune', 'vuln', 'conditionImmune', 'loseResist']);

const NUM = T.num;
const DICE = T.dice;
const BOOL = T.bool;

const SIZES = ['微型', '小型', '中型', '大型', '巨型', '超巨型'];

export function auditRuleBook(book: RuleBook): string[] {
  const out: string[] = [...book.problems];
  for (const key of book.keys()) {
    const e = book.entry(key)!;
    auditEntry(book, key, e, out);
  }
  // 核心参数里的表达式
  try {
    checkExpr(book.coreParam<string>('concentrationDc'), scopeDef('node'), NUM);
  } catch (err) {
    out.push(`core.concentrationDc：${(err as Error).message}`);
  }
  return out;
}

function auditEntry(book: RuleBook, key: string, e: Entry, out: string[]): void {
  const where = (s: string) => `${key} ${s}`;
  const expr = (src: ExprSrc | undefined, scope: ScopeKind, ty: Ty | Ty[], at: string) => {
    if (src === undefined) return;
    try { checkExpr(src, scopeDef(scope), ty); } catch (err) { out.push(`${where(at)}：${(err as Error).message}`); }
    // 体型在引擎里是中文（「小型」），写成 'S' / 'small' 永远不等
    if (typeof src === 'string') for (const m of src.matchAll(/.sizes*[!=]=s*'([^']*)'/g)) {
      if (!SIZES.includes(m[1])) out.push(`${where(at)}：体型要写 ${SIZES.join(' / ')}，「${m[1]}」永远对不上`);
    }
  };
  const tplRef = (ref: string | undefined, at: string) => {
    if (!ref) return;
    if (!book.resolveTemplate(ref, key)) out.push(`${where(at)}：效应模板「${ref}」不存在`);
  };
  /** 攻击行的开关位是布尔：写数字会被静默当成真（`reach` 尤其危险 —— 真 = 10 尺触及） */
  const flagsOf = (a: unknown, at: string) => {
    if (!a || typeof a !== 'object') return;
    for (const k of ['melee', 'ranged', 'reach', 'finesse']) {
      const v = (a as Record<string, unknown>)[k];
      if (v !== undefined && typeof v !== 'boolean') {
        out.push(`${where(`${at}.${k}`)}：要写 true / false（${k === 'reach' ? '真 = 10 尺触及，不是几尺的意思' : '写数字会被当成真'}）`);
      }
    }
  };

  const nodes = (list: Node[] | undefined, at: string) => {
    (list ?? []).forEach((n, i) => node(n, `${at}[${i}]`));
  };
  const node = (n: Node, at: string) => {
    if (!NODE_KINDS.has(n.kind)) { out.push(`${where(at)}：未知节点类型「${n.kind}」`); return; }
    switch (n.kind) {
      case 'attack':
        expr(n.bonus, 'node', NUM, `${at}.bonus`);
        expr(n.critRange, 'node', NUM, `${at}.critRange`);
        flagsOf(n.attack, `${at}.attack`);
        nodes(n.onHit, `${at}.onHit`);
        nodes(n.onMiss, `${at}.onMiss`);
        break;
      case 'save':
      case 'check':
        expr(n.dc, 'node', NUM, `${at}.dc`);
        nodes(n.onFail, `${at}.onFail`);
        nodes(n.onSuccess, `${at}.onSuccess`);
        break;
      case 'contest':
        if (!n.vs?.ability) out.push(`${where(at)}：contest 要写 vs.ability（对方用什么属性对抗）`);
        nodes(n.onWin, `${at}.onWin`);
        nodes(n.onLose, `${at}.onLose`);
        break;
      case 'reveal':
        break;
      case 'table':
        expr(n.dice, 'node', DICE, `${at}.dice`);
        if (!Array.isArray(n.rows) || !n.rows.length) out.push(`${where(at)}：table 要写 rows（每一行的 min / max / do）`);
        (n.rows ?? []).forEach((r, i) => nodes(r.do, `${at}.rows[${i}].do`));
        break;
      case 'hitDie':
        expr(n.n, 'node', NUM, `${at}.n`);
        break;
      case 'transferEffect':
        if (!n.match || (!n.match.key && !n.match.name && !n.match.tag)) out.push(`${where(at)}：transferEffect 的 match 要写 key / name / tag`);
        break;
      case 'damage':
        if (!n.dice && !n.ref) out.push(`${where(at)}：伤害节点既没有 dice 也没有 ref`);
        expr(n.dice, 'node', DICE, `${at}.dice`);
        if (n.type && /^[a-z]+\./.test(n.type)) expr(n.type, 'node', T.str, `${at}.type`);
        break;
      case 'addDamage':
        expr(n.dice, 'node', DICE, `${at}.dice`);
        if (/^[a-z]+\./.test(n.type)) expr(n.type, 'node', T.str, `${at}.type`);
        break;
      case 'heal':
      case 'tempHp':
        expr(n.amount, 'node', DICE, `${at}.amount`);
        break;
      case 'applyEffect':
        if (!n.template && !n.inline) out.push(`${where(at)}：applyEffect 既没有 template 也没有 inline`);
        tplRef(n.template, `${at}.template`);
        if (n.inline) template(n.inline, `${at}.inline`);
        expr(n.potency, 'node', NUM, `${at}.potency`);
        for (const [k, v] of Object.entries(n.state ?? {})) expr(v, 'node', T.any, `${at}.state.${k}`);
        if (n.duration) duration(n.duration, `${at}.duration`);
        break;
      case 'extendEffect':
        tplRef(n.template, `${at}.template`);
        break;
      case 'grantAction':
        if (!n.from && !n.action && !n.fromVar) out.push(`${where(at)}：grantAction 要么写 from（复制哪个条目的动作），要么写 fromVar（用前面选项挑的那个键），要么写 action（直接写动作）`);
        if (n.cost && !Array.isArray(n.cost)) out.push(`${where(at)}：grantAction 的 cost 要么不写（沿用原动作），要么是一个代价数组（空数组 = 不花任何代价）`);
        break;
      case 'removeGrant':
        if (!n.key) out.push(`${where(at)}：removeGrant 缺少 key`);
        break;
      case 'modifyCast':
        if (n.dc !== undefined) expr(n.dc, 'node', NUM, `${at}.dc`);
        if (n.attackBonus !== undefined) expr(n.attackBonus, 'node', NUM, `${at}.attackBonus`);
        if (n.slotDelta !== undefined) expr(n.slotDelta, 'node', NUM, `${at}.slotDelta`);
        if (n.durationMult !== undefined) expr(n.durationMult, 'node', NUM, `${at}.durationMult`);
        if (!n.cancel && n.dc === undefined && n.attackBonus === undefined && !n.damageType && n.slotDelta === undefined && !n.noConcentration && n.durationMult === undefined && !n.note) out.push(`${where(at)}：modifyCast 什么也没改（cancel / dc / attackBonus / damageType / slotDelta / noConcentration / durationMult 至少写一个）`);
        break;
      case 'mark':
        if (!n.name) out.push(`${where(at)}：mark 缺少 name（记号叫什么）`);
        expr(n.value, 'node', T.any, `${at}.value`);
        break;
      case 'runBranch':
        if (!['onHit', 'onMiss', 'onFail', 'onSuccess'].includes(n.branch)) out.push(`${where(at)}：runBranch 的 branch 只认 onHit / onMiss / onFail / onSuccess`);
        break;
      case 'restore':
        if (!n.resource) out.push(`${where(at)}：restore 要写 resource（资源名，比如 英雄激励）`);
        if (n.n !== undefined) expr(n.n, 'node', NUM, `${at}.n`);
        break;
      case 'refund':
        if (n.what !== 'slot' && n.what !== 'resource') out.push(`${where(at)}：refund 的 what 只认 slot / resource`);
        break;
      case 'chooseTargets':
      case 'allocate':
      case 'repeatAction':
        if (!n.prompt) out.push(`${where(at)}：${n.kind} 缺少 prompt（问人时说什么）`);
        expr(n.count, 'node', NUM, `${at}.count`);
        expr(n.min, 'node', NUM, `${at}.min`);
        if (n.within) expr(n.within.ft, 'node', NUM, `${at}.within.ft`);
        expr(n.filter, 'node', BOOL, `${at}.filter`);
        if (n.from && !['all', 'enemies', 'allies', 'targets'].includes(n.from)) out.push(`${where(at)}：from 只认 all / enemies / allies / targets`);
        if (n.kind === 'allocate') {
          if (!n.var) out.push(`${where(at)}：allocate 缺少 var（分到的数放在哪）`);
          expr(n.total, 'node', DICE, `${at}.total`);
          expr(n.maxEach, 'node', NUM, `${at}.maxEach`);
        }
        if (n.kind !== 'repeatAction') nodes(n.do, `${at}.do`);
        break;
      case 'retype':
        if (!n.value) out.push(`${where(at)}：retype 缺少 value（改成什么类型）`);
        else if (/^[a-z]+\./.test(n.value)) expr(n.value, 'node', T.str, `${at}.value`);
        break;
      case 'trimDamage':
        if (!n.from) out.push(`${where(at)}：trimDamage 缺少 from（扣哪一项的骰子）`);
        expr(n.dice, 'node', NUM, `${at}.dice`);
        break;
      case 'castFrom':
        if (!n.from && !n.fromVar) out.push(`${where(at)}：castFrom 要写 from 或 fromVar（施展哪一条动作）`);
        if (n.with) template(n.with, `${at}.with`);
        break;
      case 'resource':
        expr(n.delta, 'node', DICE, `${at}.delta`);
        break;
      case 'economy':
        expr(n.move, 'node', NUM, `${at}.move`);
        break;
      case 'choose':
        if (!n.options && !n.pool) out.push(`${where(at)}：choose 要么写 options（写死的选项），要么写 pool（引擎现算的池子）`);
        if (n.pool && !['ownSpells', 'ownCantrips', 'spells', 'attacks'].includes(n.pool.from)) out.push(`${where(at)}：choose 的 pool.from 只认 ownSpells / ownCantrips / spells / attacks`);
        expr(n.count, 'node', NUM, `${at}.count`);
        if (n.pool) {
          expr(n.pool.maxLevel, 'node', NUM, `${at}.pool.maxLevel`);
          expr(n.pool.minLevel, 'node', NUM, `${at}.pool.minLevel`);
        }
        (n.options ?? []).forEach((o, i) => {
          expr(o.when, 'node', BOOL, `${at}.options[${i}].when`);
          nodes(o.do, `${at}.options[${i}]`);
        });
        break;
      case 'number':
        if (!n.var) out.push(`${where(at)}：number 节点缺少 var（选出来的数放在哪）`);
        expr(n.min, 'node', NUM, `${at}.min`);
        expr(n.max, 'node', NUM, `${at}.max`);
        expr(n.default, 'node', NUM, `${at}.default`);
        break;
      case 'if':
        expr(n.when, 'node', BOOL, `${at}.when`);
        nodes(n.then, `${at}.then`);
        nodes(n.else, `${at}.else`);
        break;
      case 'forEach':
        nodes(n.do, `${at}.do`);
        break;
      case 'repeat':
        expr(n.n, 'node', NUM, `${at}.n`);
        nodes(n.do, `${at}.do`);
        break;
      case 'move':
        expr(n.ft, 'node', NUM, `${at}.ft`);
        break;
      case 'zone':
        if (!n.on?.length && !n.while?.length && !n.difficult && !n.light) out.push(`${where(at)}：zone 节点既没有 on（什么时候生效）、没有 while（待在里面就有的效果），也不是困难地形、不带光照`);
        if (n.light && !['bright', 'dim', 'dark', 'magicDark'].includes(n.light)) out.push(`${where(at)}：zone 的 light 只能是 bright / dim / dark / magicDark`);
        if (n.on?.length && !n.do?.length) out.push(`${where(at)}：zone 写了 on 却没有 do`);
        for (const w of n.on ?? []) if (!['enter', 'turnStart', 'turnEnd', 'create', 'leave', 'move'].includes(w)) out.push(`${where(at)}：zone 的 on 不认识「${w}」`);
        for (const w of n.while ?? []) if (w.kind !== 'applyEffect') out.push(`${where(at)}：zone 的 while 里只放 applyEffect（「${w.kind}」请写进 do）`);
        nodes(n.do, `${at}.do`);
        nodes(n.while, `${at}.while`);
        break;
      case 'modify':
        for (const m of n.modify ?? []) {
          if (!MODIFY_OPS.has(m.op)) out.push(`${where(at)}：未知修改「${m.op}」`);
          if ('value' in m) expr(m.value, 'node', m.op === 'addToRoll' || m.op === 'reduceDamage' ? DICE : NUM, `${at}.modify`);
        }
        break;
      case 'summon':
        if (!n.name) out.push(`${where(at)}：summon 节点缺少 name`);
        expr(n.count, 'node', NUM, `${at}.count`);
        expr(n.ac, 'node', NUM, `${at}.ac`);
        expr(n.hp, 'node', NUM, `${at}.hp`);
        expr(n.speed, 'node', NUM, `${at}.speed`);
        expr(n.pb, 'node', NUM, `${at}.pb`);
        expr(n.attacksPerAction, 'node', NUM, `${at}.attacksPerAction`);
        (n.attacks ?? []).forEach((a, i) => {
          expr(a.bonus, 'node', NUM, `${at}.attacks[${i}].bonus`);
          expr(a.damage, 'node', DICE, `${at}.attacks[${i}].damage`);
          flagsOf(a, `${at}.attacks[${i}]`);
          (a.extra ?? []).forEach((x, j) => expr(x.dice, 'node', DICE, `${at}.attacks[${i}].extra[${j}].dice`));
        });
        (n.actions ?? []).forEach((a) => action(a, `${at}.actions[${a.id}]`));
        (n.triggers ?? []).forEach((t) => trigger(t, `${at}.triggers[${t.id}]`));
        (n.rollMods ?? []).forEach((m, i) => rollMod(m, `${at}.rollMods[${i}]`));
        break;
      default:
        break;
    }
  };

  const rollMod = (m: RollMod, at: string) => {
    if (!ROLL_OPS.has(m.op)) out.push(`${where(at)}：未知检定修正「${m.op}」`);
    if (!m.label) out.push(`${where(at)}：检定修正缺少 label（回执上要显示来源）`);
    expr(m.when, 'rollMod', BOOL, `${at}.when`);
    const vt = m.op === 'add' || m.op === 'addDice' ? DICE : NUM;
    expr(m.value, 'rollMod', vt, `${at}.value`);
    if ((m.op === 'add' || m.op === 'addDice' || m.op === 'critRange' || m.op === 'minD20' || m.op === 'minDie' || m.op === 'targetAdd') && m.value === undefined) {
      out.push(`${where(at)}：「${m.op}」需要 value`);
    }
  };

  const trigger = (t: Trigger, at: string) => {
    for (const ev of [t.on].flat()) if (!WINDOW_EVENTS.has(ev)) out.push(`${where(at)}：触发器挂在「${ev}」上，但引擎不会为它打开窗口`);
    if (t.deferTo && !WINDOW_EVENTS.has(t.deferTo)) out.push(`${where(at)}：deferTo「${t.deferTo}」不是窗口事件`);
    expr(t.when, 'trigger', BOOL, `${at}.when`);
    // `attack != null` 是个坑：没有攻击上下文（DM 手动扣血、法术豁免伤害）时读 attack 会抛错，整笔伤害被打回来
    if (typeof t.when === 'string' && /attack\s*[!=]=\s*null/.test(t.when)) {
      out.push(`${where(at)}：别用 \`attack != null\` 判断「是不是攻击」——没有攻击上下文时会抛错；改用 ask('这次伤害来自一次攻击吗？')`);
    }
    nodes(t.do, `${at}.do`);
    for (const m of t.modify ?? []) {
      if (m.op === 'cancelUnlessSave' || m.op === 'unlessSave') expr(m.dc, 'trigger', NUM, `${at}.modify`);
      if (m.op === 'setDc' || m.op === 'setAttackBonus') expr(m.value, 'trigger', NUM, `${at}.modify`);
      if (!MODIFY_OPS.has(m.op)) out.push(`${where(at)}：未知修改「${m.op}」`);
      if ('value' in m) expr(m.value, 'trigger', m.op === 'addToRoll' || m.op === 'reduceDamage' ? DICE : NUM, `${at}.modify`);
    }
    if (t.modify?.length && (t.window ?? 'after') === 'after' && !t.deferTo) {
      out.push(`${where(at)}：modify 只能用在 before 窗口（after 时结果已经定了）`);
    }
    if (!t.do?.length && !t.modify?.length) out.push(`${where(at)}：触发器什么也不做（没有 do 也没有 modify）`);
  };

  const duration = (d: NonNullable<EffectTemplate['duration']>, at: string) => {
    for (const c of d.endsOn ?? []) {
      if (!EMITTED_EVENTS.has(c.event)) out.push(`${where(at)}.endsOn：引擎不会发出「${c.event}」事件`);
      expr(c.when, 'endsOn', BOOL, `${at}.endsOn`);
    }
    if (d.saveEnds) expr(d.saveEnds.dc, 'node', NUM, `${at}.saveEnds.dc`);
  };

  const template = (tpl: EffectTemplate, at: string) => {
    for (const s of tpl.statics ?? []) {
      if (!STATIC_KINDS.has(s.kind)) out.push(`${where(at)}：未知静态修正「${s.kind}」`);
      if (s.kind === 'ac' || s.kind === 'speed' || s.kind === 'hpMax' || s.kind === 'spellDc') expr(s.bonus, 'static', NUM, `${at}.statics`);
    }
    (tpl.rollMods ?? []).forEach((m, i) => rollMod(m, `${at}.rollMods[${i}]`));
    (tpl.triggers ?? []).forEach((t, i) => trigger(t, `${at}.triggers[${i}]`));
    for (const ref of tpl.implies ?? []) tplRef(ref, `${at}.implies`);
    // grants：给的动作要真的存在（短 id = 本条目里的动作）
    for (const g of tpl.grants ?? []) {
      const [gk, gid] = g.includes('#') ? [g.slice(0, g.indexOf('#')), g.slice(g.indexOf('#') + 1)] : [key, g];
      const ge = gk === key ? e : book.entry(gk);
      if (!ge?.actions?.some((x) => x.id === gid)) out.push(`${where(at)}.grants：没有动作「${g}」`);
    }
    nodes(tpl.onApply, `${at}.onApply`);
    nodes(tpl.onEnd, `${at}.onEnd`);
    if (tpl.duration) duration(tpl.duration, `${at}.duration`);
    if (tpl.aura) aura(tpl.aura, `${at}.aura`);
    // 双计：同一个效应既在 statics 里改 AC，又在 rollMods 里改「被攻击时的 AC」
    if ((tpl.statics ?? []).some((s) => s.kind === 'ac') && (tpl.rollMods ?? []).some((m) => m.op === 'targetAdd')) {
      out.push(`${where(at)}：同一个效应在 statics 和 rollMods 里都改了 AC（会双计，见设计稿 §0.2）`);
    }
  };

  const aura = (a: NonNullable<Entry['auras']>[number], at: string) => {
    expr(a.requires, 'aura', BOOL, `${at}.requires`);
    if (typeof a.radius === 'string') expr(a.radius, 'aura', NUM, `${at}.radius`);
    (a.grant.rollMods ?? []).forEach((m, i) => rollMod(m, `${at}.grant.rollMods[${i}]`));
    (a.grant.triggers ?? []).forEach((t, i) => trigger(t, `${at}.grant.triggers[${i}]`));
  };

  const action = (a: Action, at: string) => {
    if (a.activation === 'reaction' && !a.trigger) out.push(`${where(at)}：反应型动作必须写 trigger（什么时候可以用）`);
    if (a.trigger) {
      for (const ev of [a.trigger.on].flat()) if (!WINDOW_EVENTS.has(ev)) out.push(`${where(at)}.trigger：引擎不会为「${ev}」打开窗口`);
      expr(a.trigger.when, 'trigger', BOOL, `${at}.trigger.when`);
    }
    expr(a.requires, 'action', BOOL, `${at}.requires`);
    if (a.targeting) {
      expr(a.targeting.count, 'action', NUM, `${at}.targeting.count`);
      expr(a.targeting.filter, 'action', BOOL, `${at}.targeting.filter`);
    }
    for (const c of a.cost ?? []) if ('n' in c && c.n !== undefined) expr(c.n, 'action', NUM, `${at}.cost`);
    nodes(a.root, `${at}.root`);
  };

  (e.actions ?? []).forEach((a) => action(a, `动作「${a.id}」`));
  (e.triggers ?? []).forEach((t) => trigger(t, `触发器「${t.id}」`));
  (e.rollMods ?? []).forEach((m, i) => rollMod(m, `rollMods[${i}]`));
  (e.auras ?? []).forEach((a) => aura(a, `灵光「${a.id}」`));
  for (const [name, tpl] of Object.entries(e.effects ?? {})) template(tpl, `效应「${name}」`);
}

