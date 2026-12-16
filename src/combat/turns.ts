import { ABIL_CN, Unknown, runInt } from '../expr';
import { applyHeal, kill } from './damage';
import { d20Test } from './d20';
import { conditionsOfTemplate, effectiveView, effectsOf, endEffect, exhaustionEffect, roundsOf, templateOf } from './effects';
import { expireGrants } from './exec';
import { makeEnv } from './scope';
import { expireZones, zonesOnTurn } from './space';
import { fireWindow } from './triggers';
import { Rejected, type Tx } from './tx';
import { freshEconomy } from './view';
import type { ActiveEffect, Id } from './types';

/**
 * 回合流程与持续时间（COMBAT-DESIGN §3.4）。
 *
 * 持续时间的计数方式：
 * - rounds / minutes / max：按「施加时轮到的那个人」的回合开始计数（ticks）；
 * - until { at, of, nth }：数 `of` 那个人在锚点之后**开始**的回合（untilCount），第 nth 个时到期；
 *   `extendEffect` 把 untilCount 归零 = 重新锚定（狂暴延长）。
 */

const untilOf = (e: ActiveEffect): Id | null => {
  const u = e.duration.until;
  if (!u) return null;
  return u.of === 'bearer' ? e.bearer : e.source;
};

export function rollInitiative(tx: Tx, id: Id, cause: number | null): number {
  const v = effectiveView(tx, id);
  const r = d20Test(tx, { roller: id, kind: 'check', sub: 'initiative', ability: 'dex', bonus: v.initiative, label: '先攻', cause });
  tx.emit('initiativeSet', { id, value: r.total }, r.seq);
  return r.total;
}

/** 物件（门、箱子）：能当目标，不进先攻 */
export const isObject = (c: { base: { type?: string } }): boolean => c.base.type === '物件';

export function startCombat(tx: Tx, order: Id[] | undefined, cause: number | null, picks?: Id[]): void {
  if (tx.state.round !== null) throw new Rejected('战斗已经开始了');
  const ids = Object.keys(tx.state.combatants);
  if (!ids.length) throw new Rejected('遭遇里还没有参与者');
  let finalOrder = order?.filter((x) => ids.includes(x));
  if (!finalOrder?.length) {
    // 已经死了的怪物不排进先攻（上一场留下的尸体）；PC 死了也照排，方便 DM 处理。DM 自己给了顺序（order）的照他的来
    // 物件（门、箱子：类型「物件」）只是能被打的目标，不行动
    // 选了进战斗的人：只排他们（和他们的召唤物），别的留在场景里、战斗外
    const pool = picks ? ids.filter((id) => picks.includes(id) || picks.includes(tx.state.combatants[id].summoner ?? '')) : ids;
    const alive = pool.filter((id) => { const c = tx.state.combatants[id]; return !(c.live.dead && c.kind !== 'pc') && !isObject(c); });
    if (!alive.length) throw new Rejected(picks ? '没有选进战斗的人（或选的都已经死了）' : '遭遇里的参与者都已经死了');
    const roots = alive.filter((id) => {
      const s = tx.state.combatants[id].summoner;
      return !s || !alive.includes(s);
    });
    for (const id of roots) if (tx.state.combatants[id].initiative === null) rollInitiative(tx, id, cause);
    roots.sort((a, b) => {
      const ca = tx.state.combatants[a];
      const cb = tx.state.combatants[b];
      return (cb.initiative ?? 0) - (ca.initiative ?? 0)
        || effectiveView(tx, b).score.dex - effectiveView(tx, a).score.dex
        || a.localeCompare(b);
    });
    finalOrder = [];
    for (const r of roots) {
      finalOrder.push(r);
      const rInit = tx.state.combatants[r].initiative;
      for (const id of alive) {
        if (tx.state.combatants[id].summoner === r) {
          if (rInit !== null && tx.state.combatants[id].initiative !== rInit) {
            tx.emit('initiativeSet', { id, value: rInit }, cause);
          }
          finalOrder.push(id);
        }
      }
    }
  }
  const seq = tx.emit('combatStarted', { order: finalOrder }, cause);
  // 战斗开始前施加的效应：从现在起按第一个行动者的回合计数
  for (const e of Object.values(tx.state.effects)) {
    if (e.timing.tickOf === null) tx.emit('effectUpdated', { id: e.id, patch: { timing: { ...e.timing, tickOf: finalOrder[0] } } }, seq);
  }
  for (const id of finalOrder) fireWindow(tx, { event: 'initiativeRolled', window: 'after', actor: id, scope: {}, cause: seq });
  beginTurn(tx, finalOrder[0], seq);
}

/**
 * 移出战斗：留在场景里，不再轮回合、不算动作经济（他的召唤物跟着出去）。正在行动的先结束回合。
 * 先攻里只剩他（和他的召唤物）时不让移：直接结束战斗
 */
export function leaveCombat(tx: Tx, id: Id, cause: number | null): void {
  const st = tx.state;
  if (st.round === null) throw new Rejected('还没有开始战斗');
  const c = st.combatants[id];
  if (!c) throw new Rejected('没有这个参与者');
  if (!st.order.includes(id)) throw new Rejected(`${c.name} 不在战斗里`);
  const going = [id, ...st.order.filter((x) => st.combatants[x]?.summoner === id)];
  const rest = st.order.filter((x) => !going.includes(x));
  if (!rest.length) throw new Rejected('先攻里只剩他了：要结束就点「结束战斗」');
  // 正在行动的是他（或他的召唤物）：一直往下轮到别人
  for (let i = 0; i < going.length && going.includes(st.order[st.turnIndex]); i++) nextTurn(tx, cause);
  const cur = st.order[st.turnIndex];
  tx.emit('orderSet', { order: rest, turnIndex: Math.max(0, rest.indexOf(cur)) }, cause);
}

/**
 * 战斗外的人和战斗里的人动手了（不同阵营之间的动作）：战斗外的那些自动加入（掷先攻插队）。
 * 在动作结算完以后调（这次动作照战斗外的算，不花动作经济）
 */
export function joinByFight(tx: Tx, actor: Id, targets: Id[], cause: number | null): void {
  const st = tx.state;
  if (st.round === null) return;
  const a = st.combatants[actor];
  if (!a) return;
  const foes = targets.filter((t) => t !== actor && st.combatants[t] && st.combatants[t].side !== a.side && !isObject(st.combatants[t]));
  if (!foes.length) return;
  const join: Id[] = [];
  if (!st.order.includes(actor) && foes.some((t) => st.order.includes(t))) join.push(actor);
  if (st.order.includes(actor) || join.length) for (const t of foes) if (!st.order.includes(t) && !st.combatants[t].live.dead) join.push(t);
  for (const id of join) {
    if (st.order.includes(id)) continue;
    const seq = tx.emit('note', { text: `${st.combatants[id].name} 加入战斗`, owner: id }, cause);
    joinInitiative(tx, id, undefined, seq);
  }
}

/** 战斗中改先攻顺序：每人最多出现一次；正在行动的人必须还在（他的回合进行到一半） */
export function setOrder(tx: Tx, order: Id[], cause: number | null): void {
  const st = tx.state;
  if (st.round === null) throw new Rejected('还没有开始战斗');
  const ids = order.filter((id, i) => st.combatants[id] && order.indexOf(id) === i);
  const cur = st.order[st.turnIndex];
  const at = ids.indexOf(cur);
  if (at < 0) throw new Rejected(`现在是${st.combatants[cur]?.name ?? cur}的回合，不能把他移出先攻（先结束这个回合）`);
  if (!ids.length) throw new Rejected('先攻里至少要有一个人');
  tx.emit('orderSet', { order: ids, turnIndex: at }, cause);
}

/**
 * 战斗中把某人加进先攻：给了数就用，没给就掷；插到先攻比他低的第一个人前面（同值排在后面），
 * 他的召唤物跟在他后面一起挪。正在行动的人不能这样重排。
 */
export function joinInitiative(tx: Tx, id: Id, value: number | undefined, cause: number | null): void {
  const st = tx.state;
  if (st.round === null) throw new Rejected('还没有开始战斗');
  const c = st.combatants[id];
  if (!c) throw new Rejected('没有这个参与者');
  if (st.order[st.turnIndex] === id) throw new Rejected(`现在是${c.name}的回合，等他结束回合再重排`);
  let v: number;
  if (value != null && Number.isFinite(value)) {
    v = Math.round(value);
    tx.emit('initiativeSet', { id, value: v }, cause);
  } else v = rollInitiative(tx, id, cause);
  const moving = [id, ...st.order.filter((x) => st.combatants[x]?.summoner === id)];
  const rest = st.order.filter((x) => !moving.includes(x));
  // 召唤物（跟着主人的）不算插入点
  let at = rest.findIndex((x) => !st.combatants[x]?.summoner && (st.combatants[x]?.initiative ?? -Infinity) < v);
  if (at < 0) at = rest.length;
  const order = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
  for (const s of moving.slice(1)) if (st.combatants[s].initiative !== v) tx.emit('initiativeSet', { id: s, value: v }, cause);
  tx.emit('orderSet', { order, turnIndex: order.indexOf(st.order[st.turnIndex]) }, cause);
}

export function nextTurn(tx: Tx, cause: number | null): void {
  if (tx.state.round === null) throw new Rejected('还没有开始战斗');
  const order = tx.state.order;
  endTurn(tx, order[tx.state.turnIndex], cause);
  let idx = tx.state.turnIndex;
  let round = tx.state.round;
  for (let i = 0; i < order.length; i++) {
    idx++;
    if (idx >= order.length) { idx = 0; round++; }
    const c = tx.state.combatants[order[idx]];
    if (c && !(c.live.dead && c.kind !== 'pc')) break;     // 死掉的怪物跳过；PC 死了也照常轮到（方便 DM 处理）
  }
  if (round !== tx.state.round) {
    tx.emit('roundStarted', { round }, cause);
    expireZones(tx, round, cause);
  }
  const seq = tx.emit('turnChanged', { round, turnIndex: idx }, cause);
  beginTurn(tx, order[idx], seq);
}

export function beginTurn(tx: Tx, id: Id, cause: number | null): void {
  const seq = tx.emit('turnStarted', { id, round: tx.state.round }, cause);
  const c = tx.state.combatants[id];
  tx.emit('economyReset', { id, economy: { ...freshEconomy(effectiveView(tx, id)), once: c.economy.once } }, seq);

  for (const e of Object.values(tx.state.effects)) {
    if (!tx.state.effects[e.id]) continue;
    const timing = { ...e.timing };
    let changed = false;
    if (timing.tickOf === id) { timing.ticks++; changed = true; }
    if (untilOf(e) === id) { timing.untilCount++; changed = true; }
    if (!changed) continue;
    tx.emit('effectUpdated', { id: e.id, patch: { timing } }, seq);
    const rounds = roundsOf(e.duration);
    if (rounds > 0 && timing.ticks >= rounds) { endEffect(tx, e.id, '持续时间到', seq); continue; }
    const max = roundsOf(e.duration.max);
    if (max > 0 && timing.ticks >= max) { endEffect(tx, e.id, '达到持续时间上限', seq); continue; }
    const u = e.duration.until;
    if (u && u.at === 'turnStart' && untilOf(e) === id && timing.untilCount >= (u.nth ?? 1)) endEffect(tx, e.id, '持续时间到', seq);
  }
  rechargeCheck(tx, id, seq);
  saveEndsCheck(tx, id, 'turnStart', seq);
  if (c.kind === 'pc' && c.live.hp === 0 && !c.live.dead && !c.live.stable) deathSave(tx, id, seq);
  fireWindow(tx, { event: 'turnStarted', window: 'after', actor: id, scope: {}, cause: seq });
  zonesOnTurn(tx, id, 'turnStart', seq);
}

export function endTurn(tx: Tx, id: Id, cause: number | null): void {
  const seq = tx.emit('turnEnding', { id, round: tx.state.round }, cause);
  saveEndsCheck(tx, id, 'turnEnd', seq);
  for (const e of Object.values(tx.state.effects)) {
    if (!tx.state.effects[e.id]) continue;
    const u = e.duration.until;
    if (u && u.at === 'turnEnd' && untilOf(e) === id && e.timing.untilCount >= (u.nth ?? 1)) endEffect(tx, e.id, '持续时间到', seq);
  }
  fireWindow(tx, { event: 'turnEnded', window: 'after', actor: id, scope: {}, cause: seq });
  zonesOnTurn(tx, id, 'turnEnd', seq);
  expireGrants(tx, seq);
  // 2024 规则「每回合至多消耗 1 个法术位」是按单个生物的回合计算的，不是整轮：
  // 回合结束时清空所有人的标记，避免挡住下一个生物回合里的反应法术（护盾术、银光锐语、法术反制等）
  for (const x of Object.values(tx.state.combatants)) {
    if (x.economy.slotSpellCast) tx.emit('economyChanged', { id: x.id, patch: { slotSpellCast: false } }, seq);
  }
  tx.emit('turnEnded', { id }, seq);
}

/** 充能（吐息武器）：用过的在自己回合开始时掷 d6，达到阈值就又能用 */
function rechargeCheck(tx: Tx, id: Id, cause: number | null): void {
  const c = tx.state.combatants[id];
  for (const [k, used] of Object.entries(c.live.resourcesUsed)) {
    const m = /^充能:(\d):(.*)$/.exec(k);
    if (!m || !used) continue;
    const [[f]] = tx.roll([{ faces: 6, count: 1 }], c.controller, `${m[2]} 充能`);
    const ok = f >= Number(m[1]);
    const seq = tx.emit('note', { text: `${c.name} 的「${m[2]}」充能：d6 = ${f}${ok ? '，恢复' : '，还没好'}`, owner: id }, cause);
    if (ok) tx.emit('resourceUsed', { id, resource: k, used: 0 }, seq);
  }
}

/** 「目标在其每回合结束时可以重新进行这次豁免」 */
function saveEndsCheck(tx: Tx, bearer: Id, at: 'turnStart' | 'turnEnd', cause: number | null): void {
  for (const e of effectsOf(tx, bearer)) {
    const se = e.duration.saveEnds;
    if (!se || se.at !== at || !tx.state.effects[e.id]) continue;
    let dc = typeof e.snap.dc === 'number' ? e.snap.dc : undefined;
    if (dc === undefined && se.dc !== undefined && e.source && tx.state.combatants[e.source]) {
      const v = runInt(se.dc, makeEnv(tx, { self: e.source }));
      dc = v instanceof Unknown ? undefined : v;
    }
    if (dc === undefined) {
      tx.emit('ruleError', { where: `效应「${e.name}」`, message: '豁免结束：没有 DC（施加时没有记录，也没写 saveEnds.dc）' }, cause);
      continue;
    }
    const r = d20Test(tx, {
      roller: bearer, kind: 'save', ability: se.ability, bonus: effectiveView(tx, bearer).save[se.ability], vs: dc,
      against: ((t) => (t ? conditionsOfTemplate(tx, e.key, t) : []))(templateOf(tx, e)),
      label: `${ABIL_CN[se.ability]}豁免（摆脱「${e.name}」）`, cause,
    });
    if (r.outcome === 'success') endEffect(tx, e.id, '豁免成功', r.seq);
  }
}

export function deathSave(tx: Tx, id: Id, cause: number | null): void {
  const c = tx.state.combatants[id];
  const rule = tx.rules.coreParam<{ dc: number; nat20: string; nat1: number }>('deathSave');
  const r = d20Test(tx, { roller: id, kind: 'save', sub: 'deathSave', bonus: 0, vs: rule.dc, label: '死亡豁免', cause });
  let { s, f } = c.live.deathSaves;
  if (r.natural === 20 && rule.nat20 === 'heal1' && !r.overridden) {
    tx.emit('deathSaveResult', { id, result: '天然 20：恢复 1 点生命值' }, r.seq);
    applyHeal(tx, id, 1, '死亡豁免天然 20', r.seq);
    return;
  }
  if (r.natural === 1 && !r.overridden) f += rule.nat1;
  else if (r.outcome === 'success') s += 1;
  else f += 1;
  tx.emit('deathSavesChanged', { id, s: Math.min(3, s), f: Math.min(3, f) }, r.seq);
  if (f >= 3) { kill(tx, id, '死亡豁免失败 3 次', r.seq); return; }
  if (s >= 3) {
    tx.emit('stableChanged', { id, stable: true }, r.seq);
    tx.emit('deathSaveResult', { id, result: '伤势稳定' }, r.seq);
  }
}

/** 战斗外推进时间：按轮计数的效应一起走；回合相对的效应（「直到你的下一回合开始」）视为已经过去 */
export function advanceTime(tx: Tx, minutes: number, cause: number | null): void {
  const seq = tx.emit('timeAdvanced', { minutes }, cause);
  const rounds = Math.round(minutes * 10);
  for (const e of Object.values(tx.state.effects)) {
    if (!tx.state.effects[e.id]) continue;
    const total = roundsOf(e.duration);
    const max = roundsOf(e.duration.max);
    const ticks = e.timing.ticks + rounds;
    if ((total > 0 && ticks >= total) || (max > 0 && ticks >= max) || e.duration.until) {
      endEffect(tx, e.id, '时间流逝', seq);
      continue;
    }
    if (total > 0 || max > 0) tx.emit('effectUpdated', { id: e.id, patch: { timing: { ...e.timing, ticks } } }, seq);
  }
}

export function rest(tx: Tx, kind: 'short' | 'long', ids: Id[] | undefined, cause: number | null): void {
  const who = ids?.length ? ids : Object.keys(tx.state.combatants).filter((x) => tx.state.combatants[x].kind === 'pc');
  const seq = tx.emit('restStarted', { kind, ids: who }, cause);
  advanceTime(tx, kind === 'long' ? tx.rules.coreParam<{ long: number }>('rest').long : tx.rules.coreParam<{ short: number }>('rest').short, seq);
  for (const id of who) {
    const c = tx.state.combatants[id];
    if (!c || c.live.dead) continue;
    const v = effectiveView(tx, id);
    if (kind === 'short') {
      for (const [r, rule] of Object.entries(v.shortRest?.resources ?? c.base.shortRest?.resources ?? {})) {
        const cur = c.live.resourcesUsed[r] ?? 0;
        if (!cur) continue;
        const next = rule === 'all' ? 0 : Math.max(0, cur - rule);
        if (next !== cur) tx.emit('resourceUsed', { id, resource: r, used: next }, seq);
      }
      const pact = v.shortRest?.pact ?? c.base.shortRest?.pact;
      if (pact) {
        // 只恢复契约位：同环的普通法术位不动（多职业邪术师兼法师之类）
        const cur = c.live.slotsUsed[pact.level] ?? 0;
        const pu = Math.min(cur, c.live.pactUsed ?? Math.min(cur, pact.count));
        if (pu > 0) tx.emit('slotUsed', { id, level: pact.level, used: cur - pu, pact: true }, seq);
      }
    } else if (kind === 'long') {
      tx.emit('hpChanged', { id, hp: v.hpMax, tempHp: 0 }, seq);
      tx.emit('deathSavesChanged', { id, s: 0, f: 0 }, seq);
      for (const lvl of Object.keys(c.live.slotsUsed)) tx.emit('slotUsed', { id, level: Number(lvl), used: 0 }, seq);
      const keep = v.keepOnLongRest ?? c.base.keepOnLongRest ?? [];
      for (const r of Object.keys(c.live.resourcesUsed)) if (!keep.includes(r)) tx.emit('resourceUsed', { id, resource: r, used: 0 }, seq);
      for (const f of Object.keys(c.live.hitDiceUsed ?? {})) {
        if (c.live.hitDiceUsed?.[Number(f)]) tx.emit('hitDieUsed', { id, faces: Number(f), used: 0 }, seq);
      }
      const ex = exhaustionEffect(tx, id);
      if (ex) {
        const level = Number(ex.state.level ?? 1) - 1;
        if (level <= 0) endEffect(tx, ex.id, '长休', seq);
        else tx.emit('effectUpdated', { id: ex.id, patch: { state: { ...ex.state, level } } }, seq);
      }
    }
  }
  tx.emit('restCompleted', { kind, ids: who }, seq);
  for (const id of who) fireWindow(tx, { event: 'restCompleted', window: 'after', actor: id, scope: { event: { kind } }, cause: seq });
}

