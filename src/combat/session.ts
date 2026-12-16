import { ABIL_CN, parseDice } from '../expr';
import { applyDamagePacket, applyHeal, grantTempHp, kill, normType, rollComponent, type DamageComponent } from './damage';
import { d20Test } from './d20';
import { applyEffect, checkEndsOn, concentrationOf, effectiveView, endConcentration, endEffect, restack, skillBonus, templateOf } from './effects';
import { Dice } from '../expr';
import { engineDice } from './dice';
import { executeAction, findAction, onlyOneSpent } from './exec';
import { difficultExtra, dragAlong, editZone, dragCostMult, fearBlocks, grappledBy, ignoresDifficult, placeSummon, placeZone, relocateZone, removeZone, travel } from './space';
import { nameOf } from './scope';
import { moveWalls, nearWall, pathBlockedAt, splitWallByOpening, type Wall } from './walls';
import { ZONE_LIGHTS as LIGHTS } from './light';
import { advanceTime, isObject, joinByFight, joinInitiative, leaveCombat, nextTurn, rest, setOrder, startCombat } from './turns';
import { NeedDecision, Rejected, Tx, setPostEmit, type EngineCtx, type TapeEntry, type TxInput } from './tx';
import type { Action, CombatantView, Command, Decision, EncounterState, GameEvent, Id, OverridePatch, Settings, UserId, Zone } from './types';
import { isConditionKey } from '../keys';

setPostEmit(checkEndsOn);

/**
 * 会话：一场遭遇的完整记录与操作入口。
 *
 * 真正的记录是**事务列表**（命令 + 骰面磁带 + 回答 + 裁定），事件是它们的输出。
 * 撤销 = 丢掉末尾的事务，从起点重跑；DM 事后改结果 = 给某笔事务加一条裁定，从那里往后重跑。
 */

export const DEFAULT_SETTINGS: Settings = {
  automation: 'assist',
  dice: { '*': 'engine' },
  monsterAt0: 'dead',
  reactionTiming: 'afterResult',
  useGuesses: true,
};

export function createEncounter(id = 'enc', settings: Partial<Settings> = {}): EncounterState {
  return {
    id,
    round: null,
    turnIndex: 0,
    order: [],
    combatants: {},
    effects: {},
    answers: {},
    settings: { ...DEFAULT_SETTINGS, ...settings },
    seq: 0,
    nextId: 1,
  };
}

export type TxResult =
  | { kind: 'done'; state: EncounterState; events: GameEvent[]; tape: TapeEntry[]; answers: TxInput['answers'] }
  | { kind: 'pending'; decision: Decision; preview: GameEvent[]; tape: TapeEntry[] }
  | { kind: 'rejected'; reason: string };

/** 历史检查点步长：每 16 笔已提交事务缓存一份状态快照，加速撤销 / 裁定 / 重骰 / 回放 */
const CHECKPOINT_STRIDE = 16;

function runTxCore(draft: EncounterState, input: TxInput, ctx: EngineCtx): TxResult {
  const tx = new Tx(draft, input, ctx);
  try {
    handle(tx, input.cmd);
    const remember: Record<string, { value: boolean; scope: 'turn' | 'round' | 'sticky'; at: string }> = {};
    for (const [id, a] of tx.qAnswers) {
      if (a.scope === 'turn' || a.scope === 'round' || a.scope === 'sticky') remember[id] = { value: a.value, scope: a.scope, at: tx.turnKey() };
    }
    if (Object.keys(remember).length) tx.emit('answersRemembered', { answers: remember });
    if (input.reask) tx.emit('note', { text: '↻ 重问：这一步把可选能力重新问了一遍（关掉的也问），之前的骰子照旧' });
    // 事后重骰过的骰子：日志里记一笔；用英雄激励的扣掉（每次重放都一样扣，撤销这笔就一起撤）
    for (const t of input.tape) for (const r of t?.rerolls ?? []) {
      const c = r.who ? tx.state.combatants[r.who] : undefined;
      if (r.by === 'heroic' && c) tx.emit('resourceUsed', { id: c.id, resource: '英雄激励', used: (c.live.resourcesUsed['英雄激励'] ?? 0) + 1 });
      tx.emit('note', { text: `${r.by === 'heroic' ? `${c?.name ?? ''} 用英雄激励重骰` : 'DM 强制重骰'}：一颗骰子 ${r.from} → ${r.to}`, owner: r.who ?? null });
    }
    return { kind: 'done', state: draft, events: tx.events, tape: tx.tapeOut.slice(), answers: tx.answersOut };
  } catch (e) {
    if (e instanceof NeedDecision) return { kind: 'pending', decision: e.decision, preview: e.preview, tape: tx.tapeOut.slice() };
    if (e instanceof Rejected) return { kind: 'rejected', reason: e.message };
    return { kind: 'rejected', reason: `规则执行出错：${(e as Error).message}` };
  }
}

/** 纯函数：从 state 出发跑一笔事务。不改传入的 state */
export function runTx(state: EncounterState, input: TxInput, ctx: EngineCtx): TxResult {
  return runTxCore(structuredClone(state), input, ctx);
}

function handle(tx: Tx, cmd: Command): void {
  switch (cmd.type) {
    case 'addCombatant': {
      if (tx.state.combatants[cmd.combatant.id]) throw new Rejected(`已经有 id 为 ${cmd.combatant.id} 的参与者`);
      // 战斗中加进来的：要求进先攻的（joinInitiative）、跟着在战斗里的主人的召唤物进；别的留在战斗外
      const st0 = tx.state, sum = cmd.combatant.summoner;
      const outside = st0.round !== null && !isObject(cmd.combatant) && !cmd.joinInitiative && !(sum && st0.order.includes(sum));
      const seq = tx.emit('combatantAdded', { combatant: cmd.combatant, ...(outside ? { outside: true } : {}) });
      // 卡上带进来的效应：原样挂上（施加时的副作用早就发生过了，不再跑 onApply），再按叠加规则排一次
      if (cmd.effects?.length) {
        for (const e of cmd.effects) tx.emit('effectApplied', { effect: { ...structuredClone(e), bearer: cmd.combatant.id, appliedSeq: tx.state.seq + 1 }, bearer: cmd.combatant.id, key: e.key, name: e.name, source: e.source, carried: true }, seq);
        restack(tx, cmd.combatant.id, seq);
      }
      if (cmd.combatant.summoner) placeSummon(tx, cmd.combatant.summoner, cmd.combatant.id, cmd.combatant.base.size, seq);
      // 战斗中途加进来的（召唤物除外：它们紧跟主人）：掷先攻、按数值插队
      else if (cmd.joinInitiative && tx.state.round !== null && !isObject(cmd.combatant)) joinInitiative(tx, cmd.combatant.id, undefined, seq);
      return;
    }
    case 'removeCombatant':
      tx.emit('combatantRemoved', { id: cmd.id });
      return;
    case 'setOrder':
      setOrder(tx, cmd.order, null);
      return;
    case 'joinInitiative':
      joinInitiative(tx, cmd.id, cmd.value, null);
      return;
    case 'refreshCombatant': {
      const c = tx.state.combatants[cmd.id];
      if (!c) throw new Rejected(`没有参与者 ${cmd.id}`);
      tx.emit('baseRefreshed', { id: cmd.id, base: cmd.view, hpMaxBefore: c.base.hpMax });
      return;
    }
    case 'startCombat':
      startCombat(tx, cmd.order, null, cmd.ids);
      return;
    case 'leaveCombat':
      leaveCombat(tx, cmd.id, null);
      return;
    case 'nextTurn':
      nextTurn(tx, null);
      return;
    case 'endCombat': {
      // 战斗结束：所有专注先结束 —— 它链接的区域（匕首之云这类）会跟着一起清掉。
      // 不这么做的话：区域留在场上还能挪、专注也还占着，下一次战斗里那道法术再也放不出来。
      for (const id of Object.keys(tx.state.combatants)) {
        if (concentrationOf(tx, id)) endConcentration(tx, id, '战斗结束', null);
      }
      tx.emit('combatEnded', {});
      return;
    }
    case 'useAction': {
      const { key, action } = findAction(tx, cmd.actor, cmd.action);
      // 用背包里的武器攻击：2024 每次攻击可以顺手拔出一把
      if (cmd.action.startsWith('weapon:')) {
        const row = effectiveView(tx, cmd.actor).attacks.find((a) => `weapon:${a.id}` === cmd.action);
        if (row && row.held === false) {
          const seq = tx.emit('wielded', { id: cmd.actor, attack: row.id, held: true });
          tx.emit('note', { text: `${nameOf(tx, cmd.actor)} 拔出 ${row.name}`, owner: cmd.actor }, seq);
        }
      }
      executeAction(tx, {
        actor: cmd.actor, actionKey: key, action, targets: cmd.targets ?? [], slotLevel: cmd.slotLevel,
        force: cmd.force, cause: null, options: cmd.options,
        ...(cmd.area ? { area: cmd.area } : {}),
      });
      // 战斗外的人和战斗里的人动手了：战斗外的自动加入（结算完再加，这次动作照战斗外的算）
      joinByFight(tx, cmd.actor, cmd.targets ?? [], null);
      return;
    }
    case 'roll': {
      const v = effectiveView(tx, cmd.roller);
      const ability = cmd.ability;
      const bonus = cmd.kind === 'save' && ability ? v.save[ability]
        : cmd.skill ? skillBonus(v, cmd.skill, ability)
        : ability ? v.mod[ability] : 0;
      d20Test(tx, {
        roller: cmd.roller, kind: cmd.kind, ability, skill: cmd.skill, bonus, vs: cmd.dc,
        label: cmd.label ?? `${ability ? ABIL_CN[ability] : ''}${cmd.skill ? `（${cmd.skill}）` : ''}${cmd.kind === 'save' ? '豁免' : '检定'}`,
        cause: null,
      });
      return;
    }
    case 'applyEffect': {
      const seq = tx.emit('manualOverride', { what: 'applyEffect', to: cmd.to, template: cmd.template ?? cmd.name ?? '现场效应' });
      applyEffect(tx, {
        bearer: cmd.to, source: cmd.source ?? null, ref: cmd.template, inline: cmd.inline, name: cmd.name,
        baseKey: cmd.template ?? 'manual', duration: cmd.duration, form: cmd.form,
        origin: { kind: cmd.template && isConditionKey(cmd.template) ? 'condition' : 'manual', ref: cmd.template ?? 'manual' },
        cause: seq,
      });
      // 生命值上限降到当前生命值以下：当前生命值跟着降
      const c = tx.state.combatants[cmd.to];
      const max = c ? effectiveView(tx, cmd.to).hpMax : 0;
      if (c && c.live.hp > max) tx.emit('hpChanged', { id: cmd.to, hp: max, tempHp: c.live.tempHp }, seq);
      return;
    }
    case 'removeEffect':
      if (!tx.state.effects[cmd.id]) throw new Rejected(`没有效应 ${cmd.id}`);
      endEffect(tx, cmd.id, '手动移除', tx.emit('manualOverride', { what: 'removeEffect', id: cmd.id }));
      return;
    case 'setEffectLevel': {
      const e = tx.state.effects[cmd.id];
      if (!e) throw new Rejected(`没有效应 ${cmd.id}`);
      const tpl = templateOf(tx, e);
      if (tpl?.stack !== 'level') throw new Rejected(`「${e.name}」不分等级`);
      const level = Math.max(0, Math.round(cmd.level));
      const seq = tx.emit('manualOverride', { what: 'effectLevel', id: cmd.id, bearer: e.bearer, name: e.name, level });
      if (level === 0) { endEffect(tx, cmd.id, '手动移除', seq); return; }
      tx.emit('effectUpdated', { id: cmd.id, patch: { state: { ...e.state, level } } }, seq);
      const s2 = tx.emit('effectLevel', { bearer: e.bearer, key: e.key, name: e.name, level }, seq);
      if (tpl.deathAtLevel && level >= tpl.deathAtLevel) kill(tx, e.bearer, `${e.name}达到 ${level} 级`, s2);
      return;
    }
    case 'adjustHp': {
      const c = tx.state.combatants[cmd.id];
      if (!c) throw new Rejected(`没有参与者 ${cmd.id}`);
      const max = effectiveView(tx, cmd.id).hpMax;
      const hp = Math.max(0, Math.min(max, cmd.set ?? c.live.hp + (cmd.delta ?? 0)));
      const seq = tx.emit('manualOverride', { what: 'hp', id: cmd.id, from: c.live.hp, to: hp });
      // 手动把死了的人调回正数生命值 = DM 让他活过来
      if (c.live.dead && hp > 0) revive(tx, cmd.id, seq);
      tx.emit('hpChanged', { id: cmd.id, hp, tempHp: cmd.temp ?? c.live.tempHp }, seq);
      return;
    }
    case 'damage': {
      const seq = tx.emit('manualOverride', { what: 'damage', id: cmd.id, amount: cmd.amount, type: cmd.damageType });
      applyDamagePacket(tx, {
        source: cmd.source ?? null, target: cmd.id, components: [{ dice: Dice.constant(cmd.amount), type: cmd.damageType, from: '手动伤害' }],
        crit: false, label: '手动伤害', reduce: [],
      }, seq);
      return;
    }
    case 'groupRoll': {
      const ids = [...new Set(cmd.ids)].filter((id) => tx.state.combatants[id]);
      if (!ids.length) throw new Rejected('没有要掷骰的人');
      const save = cmd.kind === 'save';
      const note = cmd.note?.trim();
      const baseLabel = `${ABIL_CN[cmd.ability]}${cmd.skill ? `（${cmd.skill}）` : ''}${save ? '豁免' : '检定'}`; // DC 不写进来：掷骰那行自己会写「对 DC n」
      const label = note ? `${baseLabel} · ${note}` : baseLabel;
      const seq = tx.emit('manualOverride', { what: 'groupRoll', kind: cmd.kind, ids, label: label + (cmd.dc ? ` DC ${cmd.dc}` : ''), ...(save && cmd.damage ? { damage: cmd.damage, half: !!cmd.half } : {}) });
      // 伤害只掷一次，所有人共用这一次（和火球术一样）
      let comp: DamageComponent | null = null;
      if (save && cmd.damage) {
        let dice: Dice;
        try { dice = parseDice(cmd.damage.dice); } catch { throw new Rejected(`看不懂伤害「${cmd.damage.dice}」`); }
        const type = normType(cmd.damage.type || '钝击');
        const c: DamageComponent = { dice, type, from: label };
        c.rolled = { ...rollComponent(tx, c, false, 'dm', 0), crit: false };
        comp = c;
      }
      for (const id of ids) {
        const v = effectiveView(tx, id);
        const bonus = save ? v.save[cmd.ability] : cmd.skill ? skillBonus(v, cmd.skill, cmd.ability) : v.mod[cmd.ability];
        const r = d20Test(tx, { roller: id, kind: cmd.kind, ability: cmd.ability, skill: cmd.skill, bonus, ...(cmd.dc ? { vs: cmd.dc } : {}), label, cause: seq });
        if (!save) continue;
        const ok = r.outcome === 'success';
        const s2 = tx.emit(ok ? 'saveSucceeded' : 'saveFailed', { actor: null, target: id, ability: cmd.ability, dc: cmd.dc ?? 0, label }, r.seq);
        if (!comp || (ok && !cmd.half)) continue;
        applyDamagePacket(tx, {
          source: null, target: id, components: [{ ...comp }], crit: false, label, reduce: [],
          ...(ok ? { scale: 0.5 } : {}), save: { ability: cmd.ability, success: ok, half: !!cmd.half },
        }, s2);
      }
      return;
    }
    case 'heal': {
      if (!tx.state.combatants[cmd.id]) throw new Rejected(`没有参与者 ${cmd.id}`);
      const seq = tx.emit('manualOverride', { what: 'heal', id: cmd.id, amount: cmd.amount });
      // 手动治疗死了的人：DM 的裁定，先让他活过来（规则里的治疗不能复活，走 applyHeal 会被挡）
      if (tx.state.combatants[cmd.id].live.dead && cmd.amount > 0) revive(tx, cmd.id, seq);
      applyHeal(tx, cmd.id, cmd.amount, '手动治疗', seq);
      return;
    }
    case 'tempHp': {
      if (!tx.state.combatants[cmd.id]) throw new Rejected(`没有参与者 ${cmd.id}`);
      const seq = tx.emit('manualOverride', { what: 'tempHp', id: cmd.id, amount: cmd.amount });
      grantTempHp(tx, cmd.id, cmd.amount, '手动', seq);
      return;
    }
    case 'manualCast': {
      const action: Action = {
        id: 'manual', name: cmd.spell, activation: cmd.activation ?? 'none',
        cost: cmd.slotLevel ? [{ slot: { min: cmd.slotLevel, max: cmd.slotLevel } }] : [],
        concentration: cmd.concentration ? { manual: true } : undefined,
        root: [{ kind: 'note', text: `「${cmd.spell}」还没有自动化数据，效果请手动处理` }],
        tags: ['spell', 'manual'],
      };
      executeAction(tx, {
        actor: cmd.actor, actionKey: `XPHB:spell:${cmd.spell}#manual`, action, targets: cmd.targets ?? [],
        slotLevel: cmd.slotLevel, force: cmd.force, cause: null,
      });
      return;
    }
    case 'wield': {
      const row = tx.state.combatants[cmd.id] ? effectiveView(tx, cmd.id).attacks.find((a) => a.id === cmd.attack) : undefined;
      if (!row) throw new Rejected('没有这把武器');
      if ((row.held !== false) === cmd.held) return;
      const seq = tx.emit('wielded', { id: cmd.id, attack: cmd.attack, held: cmd.held });
      tx.emit('note', { text: `${nameOf(tx, cmd.id)} ${cmd.held ? '拔出' : '收起'} ${row.name}`, owner: cmd.id }, seq);
      return;
    }
    case 'setUsage': {
      if (!tx.state.combatants[cmd.id]) throw new Rejected(`没有参与者 ${cmd.id}`);
      const v = effectiveView(tx, cmd.id);
      // 只改契约位（人物卡上点契约位的方格）：同环普通位不变
      const pact = v.shortRest?.pact ?? tx.state.combatants[cmd.id].base.shortRest?.pact;
      if (cmd.pact && cmd.slot !== undefined && pact && cmd.slot === pact.level) {
        const live = tx.state.combatants[cmd.id].live;
        const total = live.slotsUsed[pact.level] ?? 0;
        const pu = Math.min(total, live.pactUsed ?? Math.min(total, pact.count));
        const used = Math.max(0, Math.min(pact.count, cmd.used));
        const seq = tx.emit('manualOverride', { what: 'usage', id: cmd.id, resource: null, slot: cmd.slot, pact: true, hitDie: null, used });
        tx.emit('slotUsed', { id: cmd.id, level: pact.level, used: total - pu + used }, seq);
        tx.emit('pactUsed', { id: cmd.id, used }, seq);
        return;
      }
      const max = cmd.slot !== undefined ? v.slots[cmd.slot] ?? 0
        : cmd.hitDie !== undefined ? v.hitDice?.[cmd.hitDie] ?? 0
        : cmd.resource ? v.resources[cmd.resource] ?? 0 : 0;
      const used = Math.max(0, Math.min(max, cmd.used));
      const seq = tx.emit('manualOverride', { what: 'usage', id: cmd.id, resource: cmd.resource ?? null, slot: cmd.slot ?? null, hitDie: cmd.hitDie ?? null, used });
      if (cmd.slot !== undefined) tx.emit('slotUsed', { id: cmd.id, level: cmd.slot, used }, seq);
      else if (cmd.hitDie !== undefined) tx.emit('hitDieUsed', { id: cmd.id, faces: cmd.hitDie, used }, seq);
      else if (cmd.resource) tx.emit('resourceUsed', { id: cmd.id, resource: cmd.resource, used }, seq);
      return;
    }
    case 'setTriggerOff': {
      if (!tx.state.combatants[cmd.id]) throw new Rejected(`没有参与者 ${cmd.id}`);
      tx.emit('triggerPref', { id: cmd.id, key: cmd.key, off: cmd.off });
      return;
    }
    case 'spendHitDie': {
      const c = tx.state.combatants[cmd.id];
      if (!c) throw new Rejected(`没有参与者 ${cmd.id}`);
      if (c.live.dead) throw new Rejected('已经死亡，不能花生命骰');
      const v = effectiveView(tx, cmd.id);
      const max = v.hitDice?.[cmd.faces] ?? c.base.hitDice?.[cmd.faces] ?? 0;
      const used = c.live.hitDiceUsed?.[cmd.faces] ?? 0;
      const count = Math.max(1, Math.round(cmd.count ?? 1));
      if (max - used < count) throw new Rejected(`d${cmd.faces} 生命骰只剩 ${Math.max(0, max - used)} 颗`);
      const [rolls] = tx.roll([{ faces: cmd.faces, count }], c.controller, `生命骰 ${count}d${cmd.faces}`);
      const conMod = v.mod.con;
      const total = rolls.reduce((sum, r) => sum + Math.max(1, r + conMod), 0);
      const seq = tx.emit('hitDieUsed', { id: cmd.id, faces: cmd.faces, used: used + count });
      const modText = conMod ? (conMod > 0 ? ` + ${conMod * count}` : ` − ${-conMod * count}`) : '';
      tx.emit('note', { text: `${c.name} 花 ${count}d${cmd.faces} 生命骰：[${rolls.join(', ')}]${modText} = ${total}`, owner: cmd.id }, seq);
      applyHeal(tx, cmd.id, total, `生命骰 ${count}d${cmd.faces}`, seq);
      return;
    }
    case 'setEconomy': {
      if (!tx.state.combatants[cmd.id]) throw new Rejected(`没有参与者 ${cmd.id}`);
      const patch: Record<string, number | boolean> = {};
      for (const k of ['action', 'bonus', 'reaction', 'move'] as const) {
        const v = cmd.patch[k];
        if (typeof v === 'number' && Number.isFinite(v)) patch[k] = Math.max(0, Math.min(k === 'move' ? 1000 : 9, Math.round(v)));
      }
      if (typeof cmd.patch.slotSpellCast === 'boolean') patch.slotSpellCast = cmd.patch.slotSpellCast;
      if (!Object.keys(patch).length) return;
      const seq = tx.emit('manualOverride', { what: 'economy', id: cmd.id, patch });
      tx.emit('economyChanged', { id: cmd.id, patch }, seq);
      return;
    }
    case 'setSize': {
      const c = tx.state.combatants[cmd.id];
      if (!c) throw new Rejected(`没有参与者 ${cmd.id}`);
      const VALID_SIZES = ['微型', '小型', '中型', '大型', '巨型', '超巨型'];
      if (!VALID_SIZES.includes(cmd.size)) throw new Rejected(`未知体型「${cmd.size}」`);
      if (c.base.size === cmd.size) return;
      const seq = tx.emit('manualOverride', { what: 'size', id: cmd.id, from: c.base.size, to: cmd.size });
      tx.emit('sizeChanged', { id: cmd.id, size: cmd.size }, seq);
      return;
    }
    case 'endConcentration':
      endConcentration(tx, cmd.id, '主动终止', null);
      return;
    case 'move': {
      const c = tx.state.combatants[cmd.id];
      if (!c) throw new Rejected(`没有参与者 ${cmd.id}`);
      // 没开战、或这个人在战斗外：不扣移动力
      if (tx.state.round === null || !tx.state.order.includes(cmd.id)) return;
      // 困难地形：路上每走进一格多花 5 尺（服务器给的 ft 只按格数算）
      const me = tx.pos?.[cmd.id];
      const extra = cmd.path && me && !ignoresDifficult(tx, cmd.id) ? difficultExtra(tx.state.zones, cmd.path, me.s, tx.state.terrain) : 0;
      // 墙、关着的门、窗：路上穿墙就不让走（服务器拖棋子时已经绕开了；force = DM 硬挪）
      if (cmd.path && me && !cmd.force && pathBlockedAt(moveWalls(tx.state.walls), cmd.path, me.s) >= 0) throw new Rejected(`${c.name} 的路被墙挡住了`);
      // 恐慌：不能自愿往恐惧源靠近
      const fear = cmd.path && !cmd.force ? fearBlocks(tx, cmd.id, cmd.path) : null;
      if (fear) throw new Rejected(fear);
      // 拖着被擒的人走：每尺多花 1 尺
      const dragged = cmd.path ? grappledBy(tx, cmd.id) : [];
      const mult = dragged.length ? dragCostMult(tx, cmd.id, dragged) : 1;
      const ft = (Math.max(0, Math.round(cmd.ft)) + extra) * mult;
      // 能力给的免费移动（灵感织衣、推击剑舞）：够走这一步就花它，不动自己的移动力
      const fm = c.freeMove && c.freeMove.at === tx.turnKey() ? c.freeMove : null;
      if (fm && ft <= fm.ft && !cmd.force) {
        const rest = fm.ft - ft;
        const fseq = tx.emit('note', { text: `${c.name} 移动 ${ft} 尺（${fm.label}给的免费移动${rest ? `，还剩 ${rest} 尺` : ''}）`, owner: cmd.id });
        tx.emit('freeMoveSet', { id: cmd.id, freeMove: rest > 0 ? { ...fm, ft: rest } : null }, fseq);
        if (cmd.path && cmd.path.length > 1) {
          travel(tx, cmd.id, cmd.path, { forced: false, cause: fseq, with: dragged, noProvoke: !fm.provoke });
          if (dragged.length) dragAlong(tx, cmd.id, cmd.path, dragged, fseq);
        }
        return;
      }
      const left = c.economy.move;
      const rough = (extra ? `，困难地形多 ${extra} 尺` : '') + (mult > 1 ? `，拖着 ${dragged.map((g) => nameOf(tx, g)).join('、')} 移动花双倍` : '');
      if (ft > left && !cmd.force) throw new Rejected(`${c.name} 只剩 ${left} 尺移动，这一步要 ${ft} 尺${rough}`);
      const seq = tx.emit('note', { text: `${c.name} 移动 ${ft} 尺（${rough ? rough.slice(1) + '，' : ''}剩 ${Math.max(0, left - ft)} 尺）`, owner: cmd.id });
      tx.emit('economyChanged', { id: cmd.id, patch: { move: Math.max(0, left - ft) } }, seq);
      if (ft > 0) onlyOneSpent(tx, cmd.id, 'move', seq);
      // 一格一格走：借机攻击、进入区域
      if (cmd.path && cmd.path.length > 1) {
        travel(tx, cmd.id, cmd.path, { forced: false, cause: seq, with: dragged });
        if (dragged.length) dragAlong(tx, cmd.id, cmd.path, dragged, seq);
      }
      return;
    }
    case 'createZone': {
      const z = cmd.zone;
      if (!z.cells?.length) throw new Rejected('区域里没有格子');
      const round = tx.state.round;
      const zone: Zone = {
        id: tx.nextId('z'), name: z.name || '区域', cells: z.cells.slice(), ...(z.tpl ? { tpl: z.tpl } : {}), source: null, entryKey: 'zone',
        on: z.on, do: z.do, ...(z.while?.length ? { while: z.while } : {}), ...(z.difficult ? { difficult: true } : {}), ...(z.light && LIGHTS.includes(z.light) ? { light: z.light } : {}), ...(z.fully ? { fully: true } : {}), affects: z.affects ?? 'all', oncePerTurn: z.oncePerTurn ?? true, confirm: !!z.confirm, link: null,
        untilRound: z.rounds && round !== null ? round + z.rounds : null, hits: {},
      };
      placeZone(tx, zone, null);
      return;
    }
    case 'removeZone': {
      const z = tx.state.zones?.[cmd.id];
      if (!z) throw new Rejected('没有这个区域');
      removeZone(tx, z, '移除', null);
      return;
    }
    case 'editZone': {
      const z = tx.state.zones?.[cmd.id];
      if (!z) throw new Rejected('没有这个区域');
      if (cmd.patch.light != null && !LIGHTS.includes(cmd.patch.light)) throw new Rejected('不认识的光照');
      editZone(tx, z, cmd.patch as Record<string, unknown>, null);
      return;
    }
    case 'setTerrain': {
      const set = new Set(cmd.clear ? [] : tx.state.terrain?.difficult ?? []);
      for (const k of cmd.add ?? []) set.add(k);
      for (const k of cmd.remove ?? []) set.delete(k);
      const before = tx.state.terrain?.difficult.length ?? 0;
      tx.emit('terrainSet', { difficult: [...set], added: set.size - before });
      return;
    }
    case 'setWalls': {
      const ok = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 10000;
      const removeSet = new Set((cmd.remove ?? []).filter((id) => tx.state.walls?.[id]));
      const add: Wall[] = [];
      // 尚未被删掉的墙（含本次新加且可能被后续门 / 窗切开的）
      const activeWalls = new Map<string, Wall>();
      if (!cmd.clear) {
        for (const [id, w] of Object.entries(tx.state.walls ?? {})) if (!removeSet.has(id)) activeWalls.set(id, w);
      }
      for (const w of cmd.add ?? []) {
        if (![...w.a, ...w.b].every(ok)) throw new Rejected('墙的坐标不对');
        if (w.a[0] === w.b[0] && w.a[1] === w.b[1]) continue;
        const kind = w.kind === 'door' || w.kind === 'window' || w.kind === 'low' ? w.kind : 'wall';
        const r = (v: number) => Math.round(v * 100) / 100;
        const created: Wall = { id: tx.nextId('w'), a: [r(w.a[0]), r(w.a[1])], b: [r(w.b[0]), r(w.b[1])], kind };
        // 画门 / 窗叠在已有墙段上时，自动把底下的墙切开，避免开着的门仍被墙挡住移动、视线或掩护
        if (kind === 'door' || kind === 'window') {
          for (const [wid, existing] of [...activeWalls.entries()]) {
            if (existing.kind !== 'wall') continue;
            const pieces = splitWallByOpening(existing, created);
            if (!pieces) continue;
            activeWalls.delete(wid);
            if (tx.state.walls?.[wid]) removeSet.add(wid);
            else {
              const idx = add.findIndex((x) => x.id === wid);
              if (idx >= 0) add.splice(idx, 1);
            }
            for (const p of pieces) {
              const nw: Wall = { id: tx.nextId('w'), a: p.a, b: p.b, kind: 'wall' };
              add.push(nw);
              activeWalls.set(nw.id, nw);
            }
          }
        }
        add.push(created);
        activeWalls.set(created.id, created);
      }
      const remove = [...removeSet];
      if (!add.length && !remove.length && !cmd.clear) return;
      tx.emit('wallsChanged', { add, remove, ...(cmd.clear ? { clear: true } : {}) });
      return;
    }
    case 'door': {
      const d = tx.state.walls?.[cmd.id];
      if (!d || d.kind !== 'door') throw new Rejected('没有这扇门');
      // 只改锁状态（如 DM 按住 Shift 点击门）时，保持原有开关状态不变
      const open = cmd.open !== undefined ? cmd.open : cmd.locked !== undefined ? !!d.open : !d.open;
      const locked = cmd.locked ?? !!d.locked;
      if (cmd.by) {
        const who = tx.state.combatants[cmd.by];
        const p = tx.pos?.[cmd.by];
        if (!who || !p) throw new Rejected('要先把棋子放到地图上');
        if (!nearWall(d, p)) throw new Rejected(`${who.name} 要先走到门边`);
        if (open && !d.open && d.locked) throw new Rejected('门锁着，打不开');
        if (cmd.locked !== undefined) throw new Rejected('只有 DM 能上锁、开锁');
      }
      if (open === !!d.open && locked === !!d.locked) return;
      const who = cmd.by ? nameOf(tx, cmd.by) : '';
      const what = open !== !!d.open ? (open ? '打开了门' : '关上了门') : locked ? '锁上了门' : '打开了门锁';
      tx.emit('doorSet', { id: d.id, open, locked, text: `${who}${what}` });
      return;
    }
    case 'moveZone': {
      const z = tx.state.zones?.[cmd.id];
      if (!z) throw new Rejected('没有这个区域');
      if (!cmd.cells?.length) throw new Rejected('区域里没有格子');
      relocateZone(tx, z, cmd.cells, cmd.tpl, null);
      return;
    }
    case 'advanceTime':
      advanceTime(tx, cmd.minutes, null);
      return;
    case 'rest':
      rest(tx, cmd.kind, cmd.ids, null);
      return;
    case 'setSettings':
      tx.emit('settingsChanged', { patch: cmd.settings });
      return;
  }
}

export type DispatchResult =
  | { status: 'done'; events: GameEvent[] }
  | { status: 'pending'; decision: Decision; preview: GameEvent[] }
  | { status: 'rejected'; reason: string };

interface TxRecord {
  input: TxInput;
  events: GameEvent[];
}

export interface SessionSave {
  base: EncounterState;
  inputs: TxInput[];
  pending: TxInput | null;
  /** 前几笔已归档（CARD-LIVE.md §2.3）：写进了人物卡，不能再撤销、裁定、重骰 */
  locked?: number;
}

/** 增量同步包：仅包含自 fromTx 以来新增的事务与最新 pending */
export interface SessionDelta {
  /** 客户端当前已有的事务数（与本地 transactions.length 不一致时应回退全量同步） */
  fromTx: number;
  /** 新增的已完成事务输入 */
  append: TxInput[];
  /** 当前等待中的事务输入（null = 无等待） */
  pending: TxInput | null;
  /** 已归档锁定点 */
  locked?: number;
}

export class Session {
  private readonly base: EncounterState;
  private baseKey: string | null = null;
  private txs: TxRecord[] = [];
  private txKeys: string[] = [];
  /** 事后裁定导致重跑时，排在暂停事务后面、还没重跑的事务 */
  private queue: TxInput[] = [];
  /** 定期状态检查点：key = 已完成事务数（CHECKPOINT_STRIDE 的倍数），value = 对应时刻的状态快照 */
  private checkpoints = new Map<number, EncounterState>();
  /** view() / read() 只读缓存：复用同一个只读 Tx 命中 effectiveView 的 WeakMap，避免每次查询都 structuredClone 整场状态 */
  private viewTxCache: { state: EncounterState; seq: number; tx: Tx } | null = null;
  state: EncounterState;
  pending: { input: TxInput; decision: Decision; preview: GameEvent[] } | null = null;
  /** 前几笔已归档：撤销、事后裁定、重骰、重放最后一步都不能碰到它们 */
  locked = 0;

  constructor(init: EncounterState, readonly ctx: EngineCtx) {
    this.base = structuredClone(init);
    this.state = structuredClone(init);
  }

  private readTx(): Tx {
    let hit = this.viewTxCache;
    if (!hit || hit.state !== this.state || hit.seq !== this.state.seq) {
      const tx = new Tx(this.state, { cmd: { type: 'endCombat' }, by: 'view', tape: [], answers: {}, overrides: [] }, this.ctx);
      hit = { state: this.state, seq: this.state.seq, tx };
      this.viewTxCache = hit;
    }
    return hit.tx;
  }

  /** 某个参与者当前的有效数值（基础 + 效应的静态部分）—— 界面和测试用 */
  view(id: string): CombatantView {
    return effectiveView(this.readTx(), id);
  }

  /** 在当前状态上做只读查询（复用内部 viewTxCache，不深拷贝 state；回调内不得修改状态） */
  read<T>(fn: (tx: Tx) => T): T {
    return fn(this.readTx());
  }

  /** 在当前状态副本上做隔离查询（深拷贝 state，供测试或需要隔离草稿的场景使用） */
  peek<T>(fn: (tx: Tx) => T): T {
    const tx = new Tx(structuredClone(this.state), { cmd: { type: 'endCombat' }, by: 'view', tape: [], answers: {}, overrides: [] }, this.ctx);
    return fn(tx);
  }

  get events(): GameEvent[] {
    return this.txs.flatMap((t) => t.events);
  }

  get transactions(): ReadonlyArray<Readonly<TxRecord>> {
    return this.txs;
  }

  dispatch(cmd: Command, by: UserId = 'dm'): DispatchResult {
    if (this.pending) return { status: 'rejected', reason: `还有一个决定没有回答：${this.pending.decision.prompt}` };
    const positions = this.ctx.positions?.() ?? undefined;
    const diagonal = positions ? this.ctx.diagonal?.() : undefined;
    const vision = positions ? this.ctx.vision?.() : undefined;
    const light = vision ? this.ctx.light?.() ?? null : null;
    const cover = positions ? this.ctx.cover?.() : undefined;
    return this.run({ cmd, by, tape: [], answers: {}, overrides: [], ...(positions ? { positions } : {}), ...(diagonal && diagonal !== '5' ? { diagonal } : {}), ...(vision ? { vision: true as const } : {}), ...(light ? { light } : {}), ...(cover ? { cover: true as const } : {}) });
  }

  /** 回答当前的决定。实体骰的回答是骰面（number[][]），会写进磁带 */
  decide(value: unknown, decisionId?: string): DispatchResult {
    const p = this.pending;
    if (!p) return { status: 'rejected', reason: '没有等待中的决定' };
    if (decisionId && decisionId !== p.decision.id) return { status: 'rejected', reason: `决定 ${decisionId} 已过期（当前是 ${p.decision.id}）` };
    const input = structuredClone(p.input);
    if (p.decision.kind === 'physicalDice') {
      const idx = Number(p.decision.id.split(':')[1]);
      const reqs = p.decision.dice ?? [];
      // 'roll'：确认掷骰 —— 由引擎（战役遭遇里是服务器）来掷；'roll-dark'：同上，但是暗骰（别人的 3D 骰子不显示点数）
      const dark = value === 'roll-dark';
      const auto = value === 'roll' || dark;
      const faces = auto ? engineDice().roll(reqs, '')! : value as number[][];
      const bad = reqs.some((r, i) => !Array.isArray(faces?.[i]) || faces[i].length !== r.count || faces[i].some((f) => !Number.isInteger(f) || f < 1 || f > r.faces));
      if (bad) return { status: 'rejected', reason: '骰面不合法（个数或点数不对）' };
      input.tape[idx] = { sig: reqs.map((r) => `${r.count}d${r.faces}`).join('+'), faces, source: auto ? 'engine' : 'physical', user: p.decision.to, ...(dark ? { dark: true } : {}) };
    } else {
      input.answers[p.decision.id] = { kind: p.decision.kind, value };
    }
    this.pending = null;
    return this.run(input);
  }

  /** 存档：起点 + 每笔事务的输入（命令、骰面磁带、回答、裁定）+ 等待中的那笔（深拷贝副本） */
  save(): SessionSave {
    return {
      base: structuredClone(this.base),
      inputs: this.txs.map((t) => structuredClone(t.input)),
      pending: this.pending ? structuredClone(this.pending.input) : null,
      ...(this.locked ? { locked: this.locked } : {}),
    };
  }

  /** 存档（零拷贝视图）：与 save() 同构，专供 JSON.stringify 直接序列化使用（调用方不得修改返回对象） */
  rawSave(): SessionSave {
    return {
      base: this.base,
      inputs: this.txs.map((t) => t.input),
      pending: this.pending ? this.pending.input : null,
      ...(this.locked ? { locked: this.locked } : {}),
    };
  }

  /** 归档到第 n 笔：前 n 笔锁住（只能往后锁，不能解开） */
  lock(n: number): void {
    this.locked = Math.max(this.locked, Math.min(this.txs.length, Math.floor(n)));
  }
  private lockedMsg(): string { return `前 ${this.locked} 笔已经归档（写进了人物卡），不能再改`; }

  /** 读档：从存档的起点把事务重跑一遍（磁带里有骰面，结果和存档时一样） */
  static restore(save: SessionSave, ctx: EngineCtx): Session {
    const s = new Session(save.base, ctx);
    s.rebuild(save.inputs);
    if (save.pending && !s.pending) s.run(save.pending);
    s.lock(save.locked ?? 0);
    return s;
  }

  /**
   * 增量应用远端推送的新事务与 pending：只跑 append 里的事务和新的 pending，不从第 0 笔重放。
   * 返回 false 表示本地与远端不连续或重放出现分歧，调用方应回退拉取全量快照。
   */
  applyDelta(delta: SessionDelta): boolean {
    if (delta.fromTx !== this.txs.length) return false;
    if (delta.locked !== undefined && delta.locked < this.locked) return false;
    const nextPendingKey = delta.pending ? JSON.stringify(delta.pending) : null;
    if (!delta.append.length) {
      const curPendingKey = this.pending ? JSON.stringify(this.pending.input) : null;
      if (curPendingKey !== nextPendingKey) {
        this.pending = null;
        this.queue = [];
        if (delta.pending) {
          const r = this.run(structuredClone(delta.pending));
          if (r.status !== 'pending') return false;
        }
      }
      if (delta.locked !== undefined) this.lock(delta.locked);
      return true;
    }
    this.pending = null;
    this.queue = [];
    for (const input of delta.append) {
      const r = this.run(structuredClone(input));
      if (r.status !== 'done') return false;
    }
    if (delta.pending) {
      const r = this.run(structuredClone(delta.pending));
      if (r.status !== 'pending') return false;
    }
    if (delta.locked !== undefined) this.lock(delta.locked);
    return true;
  }

  /**
   * 与完整存档同步：若起点与已有前缀一致，仅增量补跑新增事务 / 更新 pending；
   * 若历史被撤销、裁定或重骰改写，则自动回退全量重放。起点不同返回 'base-mismatch'。
   */
  syncFrom(save: SessionSave): 'incremental' | 'full' | 'base-mismatch' {
    if (this.getBaseKey() !== JSON.stringify(save.base)) return 'base-mismatch';
    const nextLocked = save.locked ?? 0;
    let commonLen = 0;
    const minLen = Math.min(this.txs.length, save.inputs.length);
    while (commonLen < minLen && this.getTxKey(commonLen) === JSON.stringify(save.inputs[commonLen])) {
      commonLen++;
    }
    const prefixMatch = commonLen === this.txs.length && save.inputs.length >= this.txs.length && nextLocked >= this.locked;
    if (prefixMatch) {
      const ok = this.applyDelta({
        fromTx: this.txs.length,
        append: save.inputs.slice(this.txs.length),
        pending: save.pending,
        locked: nextLocked,
      });
      if (ok) return 'incremental';
    }
    this.pending = null;
    this.locked = 0;
    this.rebuild(structuredClone(save.inputs), commonLen);
    if (save.pending && !this.pending) this.run(structuredClone(save.pending));
    this.lock(nextLocked);
    return 'full';
  }

  private getBaseKey(): string {
    if (this.baseKey === null) this.baseKey = JSON.stringify(this.base);
    return this.baseKey;
  }

  private getTxKey(i: number): string {
    if (this.txKeys[i] === undefined) this.txKeys[i] = JSON.stringify(this.txs[i].input);
    return this.txKeys[i];
  }

  /** 回放：从最近检查点起步只重跑到第 n 笔事务（0 <= n <= transactions.length），返回那一刻的只读会话快照 */
  replayTo(n: number): Session {
    const k = Math.max(0, Math.min(this.txs.length, Math.floor(n)));
    const s = new Session(this.base, this.ctx);
    if (k === 0) return s;
    let startIdx = 0;
    let startState: EncounterState | null = null;
    if (k === this.txs.length) {
      startIdx = k;
      startState = structuredClone(this.state);
    } else {
      const cpIdx = this.nearestCheckpoint(k);
      if (cpIdx > 0) {
        startIdx = cpIdx;
        startState = structuredClone(this.checkpoints.get(cpIdx)!);
      }
    }
    if (startIdx > 0 && startState) {
      s.txs = this.txs.slice(0, startIdx).map((t) => ({ input: structuredClone(t.input), events: structuredClone(t.events) }));
      s.state = startState;
      for (const [ck, cs] of this.checkpoints) {
        if (ck <= startIdx) s.checkpoints.set(ck, structuredClone(cs));
      }
      if (startIdx < k) {
        s.queue = this.txs.slice(startIdx, k).map((t) => structuredClone(t.input));
        s.drain(true);
      }
      return s;
    }
    s.rebuild(this.txs.slice(0, k).map((t) => structuredClone(t.input)));
    return s;
  }

  /** 放弃等待中的事务（什么都没发生过）。重放到一半放弃 = 那一步恢复成重放之前的样子 */
  cancelPending(): void {
    const redo = this.pending?.input.redo ? this.pending.input : null;
    this.pending = null;
    this.queue = [];
    if (redo) {
      const { redo: old, reask: _r, ...rest } = redo;
      this.run({ ...rest, tape: old!.tape, answers: old!.answers, ...(old!.reask ? { reask: old!.reask } : {}) });
    }
  }

  /**
   * 重放最后一步：同一条命令再结算一遍，骰面和回答照旧，但可选能力全部重新问 ——
   * 连 who（'all' 或几个控制者）用「不问我」关掉的也问。给幸运、英雄激励、银光锐语这类
   * 「平时关着省事，偶尔想用」的能力用：不用一直开着，也不用撤销重来（那样骰子就变了）。
   * 这次用了哪项能力，从那里往后的骰子重新掷（结算可能走到别的路上）。
   */
  redoLast(who: 'all' | UserId[]): DispatchResult {
    if (this.pending) return { status: 'rejected', reason: '先处理完等待中的决定' };
    const last = this.txs[this.txs.length - 1];
    if (!last) return { status: 'rejected', reason: '还没有可以重放的步骤' };
    if (this.txs.length - 1 < this.locked) return { status: 'rejected', reason: this.lockedMsg() };
    const prev = last.input.reask;
    const reask: 'all' | UserId[] = who === 'all' || prev === 'all' ? 'all' : [...new Set([...(prev ?? []), ...who])];
    const { redo: _old, ...input } = structuredClone(last.input);
    const prevLen = this.txs.length - 1;
    this.rebuild(this.txs.slice(0, prevLen).map((t) => t.input), prevLen);
    return this.run({ ...input, tape: [], answers: {}, reask, redo: { tape: input.tape, answers: input.answers, ...(prev ? { reask: prev } : {}) } });
  }

  /** 撤销最后几笔（最多撤到已归档的那里为止） */
  undo(count = 1): void {
    this.cancelPending();
    const keepLen = Math.max(this.locked, this.txs.length - count);
    const keep = this.txs.slice(0, keepLen).map((t) => t.input);
    this.rebuild(keep, keepLen);
  }

  /** 回滚到第 txCount 笔之后的状态（0 = 回到第 1 笔前；不能越过已归档锁定点）。返回实际撤回的笔数 */
  rollbackTo(txCount: number): number {
    const target = Math.max(this.locked, Math.min(this.txs.length, Math.floor(txCount)));
    const diff = this.txs.length - target;
    if (diff <= 0) {
      if (this.pending) this.cancelPending();
      return 0;
    }
    this.undo(diff);
    return diff;
  }

  /** DM 事后改某笔事务里的结果（§15.3）：从那笔事务开始，带着裁定重跑后面所有事务 */
  override(txIndex: number, patch: OverridePatch): DispatchResult {
    if (this.pending) return { status: 'rejected', reason: '先处理完等待中的决定' };
    const t = this.txs[txIndex];
    if (!t) return { status: 'rejected', reason: `没有第 ${txIndex} 笔事务` };
    if (txIndex < this.locked) return { status: 'rejected', reason: this.lockedMsg() };
    const inputs = this.txs.map((x, i) => (i >= txIndex ? structuredClone(x.input) : x.input));
    inputs[txIndex].overrides = [...inputs[txIndex].overrides.filter((o) => !sameTarget(o, patch)), patch];
    return this.rebuild(inputs, txIndex);
  }

  /**
   * 事后重骰**一颗**骰子：骰子带上第 tape 格、第 term 组、第 face 颗，原地换成新点数，再从那笔事务重放。
   * 规格不变，所以后面的骰子照旧对得上 —— 豁免重骰了还是没过，伤害骰一颗不变；改成过了，就按原来的伤害骰减半。
   *   - by: 'heroic'：who 用英雄激励（只能是最后一笔、骰子是 who 的控制者掷的、who 还有英雄激励）；
   *   - by: 'dm'：DM 强制，哪一笔都行、不花东西。
   * value：新点数（实体骰时由人填）；不给就用掷骰者的骰子来源掷一颗。
   */
  rerollDie(txIndex: number, at: { tape: number; term: number; face: number }, o: { by: 'heroic' | 'dm'; who?: Id; value?: number }): DispatchResult {
    const no = (reason: string): DispatchResult => ({ status: 'rejected', reason });
    if (this.pending) return no('先处理完等待中的决定');
    const t = this.txs[txIndex];
    if (!t) return no(`没有第 ${txIndex} 笔事务`);
    if (txIndex < this.locked) return no(this.lockedMsg());
    const entry = t.input.tape[at.tape];
    const sigTerm = entry?.sig.split('+')[at.term];
    const faces = Number(/d(\d+)$/.exec(sigTerm ?? '')?.[1]);
    const old = entry?.faces[at.term]?.[at.face];
    if (!entry || !faces || old === undefined) return no('找不到这颗骰子');
    if (o.by === 'heroic') {
      if (txIndex !== this.txs.length - 1) return no('英雄激励只能重骰刚掷的骰子（最后一笔里的）');
      const c = o.who ? this.state.combatants[o.who] : undefined;
      if (!c) return no('没有指定用谁的英雄激励');
      if (!entry.user || entry.user !== c.controller) return no(`这颗骰子不是 ${c.name} 掷的`);
      const left = this.read((tx) => (effectiveView(tx, c.id).resources['英雄激励'] ?? 0) - (c.live.resourcesUsed['英雄激励'] ?? 0));
      if (left < 1) return no(`${c.name} 没有英雄激励`);
    }
    let value = o.value;
    if (value === undefined) {
      // 「点一下掷」的人：照样由引擎掷（和确认掷骰一样）；实体骰的要人填
      const src = this.ctx.diceFor(entry.user ?? 'dm');
      const got = src.roll([{ faces, count: 1 }], '重骰', 'other') ?? (src.id === 'confirm' ? engineDice().roll([{ faces, count: 1 }], '')! : null);
      if (!got) return no('这颗骰子是实体骰：请填新的点数');
      value = got[0][0];
    }
    if (!Number.isInteger(value) || value < 1 || value > faces) return no(`点数要在 1～${faces} 之间`);
    const inputs = this.txs.map((x, i) => (i >= txIndex ? structuredClone(x.input) : x.input));
    const e = inputs[txIndex].tape[at.tape];
    e.faces[at.term][at.face] = value;
    e.rerolls = [...(e.rerolls ?? []), { term: at.term, face: at.face, from: old, to: value, by: o.by, ...(o.who ? { who: o.who } : {}) }];
    return this.rebuild(inputs, txIndex);
  }

  private nearestCheckpoint(target: number): number {
    let best = 0;
    for (const k of this.checkpoints.keys()) {
      if (k <= target && k > best) best = k;
    }
    return best;
  }

  private maybeSaveCheckpoint(): void {
    const len = this.txs.length;
    if (len > 0 && len % CHECKPOINT_STRIDE === 0) {
      this.checkpoints.set(len, structuredClone(this.state));
    }
  }

  /** 原地重放中途遇到 pending / rejected 时，从最近检查点重建未污染的当前状态（最多重跑 < CHECKPOINT_STRIDE 笔） */
  private recoverCleanState(): void {
    const len = this.txs.length;
    const cpIdx = this.nearestCheckpoint(len);
    const clean = cpIdx > 0 ? structuredClone(this.checkpoints.get(cpIdx)!) : structuredClone(this.base);
    for (let i = cpIdx; i < len; i++) {
      const r = runTxCore(clean, this.txs[i].input, this.ctx);
      if (r.kind !== 'done') throw new Error(`重放历史事务 #${i} 失败`);
    }
    this.state = clean;
    this.viewTxCache = null;
  }

  private rebuild(inputs: TxInput[], keepPrefix = 0): DispatchResult {
    const validPrefix = Math.max(0, Math.min(keepPrefix, this.txs.length, inputs.length));
    let startIdx = 0;
    let startState: EncounterState;
    if (validPrefix === this.txs.length && validPrefix > 0) {
      startIdx = validPrefix;
      startState = structuredClone(this.state);
    } else {
      const cpIdx = this.nearestCheckpoint(validPrefix);
      startIdx = cpIdx;
      startState = cpIdx > 0 ? structuredClone(this.checkpoints.get(cpIdx)!) : structuredClone(this.base);
    }
    this.txs.length = startIdx;
    this.txKeys.length = startIdx;
    for (const k of [...this.checkpoints.keys()]) {
      if (k > startIdx) this.checkpoints.delete(k);
    }
    this.viewTxCache = null;
    this.state = startState;
    this.queue = inputs.slice(startIdx);
    return this.drain(true);
  }

  private drain(freshDraft = false): DispatchResult {
    let last: DispatchResult = { status: 'done', events: [] };
    if (!this.queue.length) return last;
    // 历史批量重放：在独立草稿 state 上原地推进，省去每笔事务的整场深拷贝；
    // 每 CHECKPOINT_STRIDE 笔存一份快照，遇 pending / rejected 时从最近检查点恢复干净状态。
    let draft = freshDraft ? this.state : structuredClone(this.state);
    this.viewTxCache = null;
    while (this.queue.length) {
      const input = this.queue.shift()!;
      const out = runTxCore(draft, input, this.ctx);
      if (out.kind === 'done') {
        const { redo, ...kept } = input;
        this.txs.push({ input: { ...kept, tape: out.tape, ...(redo ? { answers: out.answers } : {}) }, events: out.events });
        draft = out.state;
        this.state = draft;
        this.maybeSaveCheckpoint();
        last = { status: 'done', events: out.events };
        continue;
      }
      this.recoverCleanState();
      if (out.kind === 'pending') {
        this.pending = { input: { ...input, tape: out.tape }, decision: out.decision, preview: out.preview };
        return { status: 'pending', decision: out.decision, preview: out.preview };
      }
      return { status: 'rejected', reason: out.reason };
    }
    return last;
  }

  private run(input: TxInput, fromQueue = false): DispatchResult {
    const out = runTx(this.state, input, this.ctx);
    if (out.kind === 'done') {
      // 重放结束：这一趟实际用的骰面和回答就是这笔事务的了（上一次的不用再留）
      const { redo, ...kept } = input;
      this.txs.push({ input: { ...kept, tape: out.tape, ...(redo ? { answers: out.answers } : {}) }, events: out.events });
      this.state = out.state;
      this.viewTxCache = null;
      this.maybeSaveCheckpoint();
      if (!fromQueue && this.queue.length) {
        const rest = this.drain(true);
        if (rest.status !== 'done') return rest;
      }
      return { status: 'done', events: out.events };
    }
    if (out.kind === 'pending') {
      this.pending = { input: { ...input, tape: out.tape }, decision: out.decision, preview: out.preview };
      return { status: 'pending', decision: out.decision, preview: out.preview };
    }
    return { status: 'rejected', reason: out.reason };
  }
}

function sameTarget(a: OverridePatch, b: OverridePatch): boolean {
  if ('roll' in a && 'roll' in b) return a.roll === b.roll;
  if ('damage' in a && 'damage' in b) return a.damage === b.damage;
  return false;
}

/** DM 手动复活：去掉死亡、清空死亡豁免 */
function revive(tx: Tx, id: string, cause: number): void {
  tx.emit('deadChanged', { id, dead: false }, cause);
  tx.emit('deathSavesChanged', { id, s: 0, f: 0 }, cause);
  tx.emit('note', { text: `${tx.state.combatants[id].name} 被 DM 复活`, owner: id }, cause);
}

