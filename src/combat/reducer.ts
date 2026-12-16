import type { ActiveEffect, Combatant, EncounterState, Economy, GameEvent, GrantedEntry, RememberedAnswer, Settings, TurnLog, Zone } from './types';
import type { Wall } from './walls';

/** 按 EncounterState 实例追踪面板视图版本号：仅当影响 effectiveView / 灵光的事件发生时递增 */
const viewVersions = new WeakMap<EncounterState, number>();

/** 读取当前状态的面板视图版本号（供 effects.ts 的视图与灵光缓存判断是否失效） */
export function viewVersionOf(s: EncounterState): number {
  return viewVersions.get(s) ?? 0;
}

/** 会影响参与者有效面板（effectiveView / aurasCovering）的事件类型 */
export const VIEW_EVENTS = new Set([
  'combatantAdded', 'combatantRemoved', 'baseRefreshed', 'sizeChanged', 'deadChanged',
  'wielded', 'entryGranted', 'entryRevoked',
  'effectApplied', 'effectEnded', 'effectUpdated',
  'moved', 'hpChanged', 'answersRemembered',
]);

/**
 * Reducer：**唯一**修改遭遇状态的地方。
 *
 * 约定：
 * - 改状态的事件都带**绝对值**（hp = 12，而不是 -5）。重放、撤销、事后改结果都不会累积误差。
 * - 叙事事件（d20Rolled / attackHit / damageApplied …）不改状态，这里直接忽略。
 * - 传进来的 state 是事务自己的草稿（已经克隆过），这里原地修改。
 */
export function applyEvent(s: EncounterState, ev: GameEvent): void {
  s.seq = ev.seq;
  if (VIEW_EVENTS.has(ev.type)) {
    viewVersions.set(s, (viewVersions.get(s) ?? 0) + 1);
  }
  const p = ev.payload as Record<string, any>;
  const c = (id: string): Combatant => {
    const x = s.combatants[id];
    if (!x) throw new Error(`事件 ${ev.type} 指向不存在的参与者 ${id}`);
    return x;
  };
  switch (ev.type) {
    case 'zoneCreated': {
      const z = p.zone as Zone;
      (s.zones ??= {})[z.id] = structuredClone(z);
      const n = Number(/^z(\d+)$/.exec(z.id)?.[1]);
      if (Number.isFinite(n) && s.nextId <= n) s.nextId = n + 1;
      break;
    }
    case 'zoneMoved': {
      const z = s.zones?.[p.id as string];
      if (z) {
        z.cells = (p.cells as string[]).slice();
        if (p.tpl) z.tpl = structuredClone(p.tpl as Record<string, unknown>);
        else delete z.tpl;
      }
      break;
    }
    case 'zoneEdited': {
      const z = s.zones?.[p.id as string];
      if (z) {
        for (const [k, v] of Object.entries(p.patch as Record<string, unknown>)) {
          if (v === undefined) continue;
          if (k === 'while' && Array.isArray(v) && !v.length) delete z.while;
          else if (k === 'light' && v === null) delete z.light;
          else (z as unknown as Record<string, unknown>)[k] = structuredClone(v);
        }
      }
      break;
    }
    case 'wallsChanged': {
      const w = p.clear ? {} : { ...(s.walls ?? {}) };
      for (const id of (p.remove as string[] | undefined) ?? []) delete w[id];
      for (const x of (p.add as Wall[] | undefined) ?? []) w[x.id] = structuredClone(x);
      s.walls = w;
      break;
    }
    case 'doorSet': {
      const d = s.walls?.[p.id as string];
      if (d) {
        if (p.open) d.open = true; else delete d.open;
        if (p.locked) d.locked = true; else delete d.locked;
      }
      break;
    }
    case 'terrainSet':
      s.terrain = { difficult: (p.difficult as string[]).slice() };
      break;
    case 'zoneRemoved':
      if (s.zones) delete s.zones[p.id as string];
      break;
    case 'zoneHit': {
      const z = s.zones?.[p.zone as string];
      if (z) z.hits[p.id as string] = p.at as string;
      break;
    }
    case 'zoneMarked': {
      const z = s.zones?.[p.zone as string];
      if (z) z.marks = structuredClone(p.marks as Record<string, unknown>);
      break;
    }
    case 'entryGranted': {
      const id = p.id as string;
      const key = p.key as string;
      ((s.grants ??= {})[id] ??= {})[key] = structuredClone({ entry: p.entry, untilTurn: p.untilTurn ?? null }) as GrantedEntry;
      break;
    }
    case 'entryRevoked': {
      const id = p.id as string;
      const all = s.grants;
      const map = all?.[id];
      if (all && map) {
        delete map[p.key as string];
        if (!Object.keys(map).length) delete all[id];
      }
      break;
    }
    case 'combatantAdded': {
      const cb = p.combatant as Combatant;
      s.combatants[cb.id] = structuredClone(cb);
      const n = Number(/^s(\d+)$/.exec(cb.id)?.[1]);
      if (Number.isFinite(n) && s.nextId <= n) s.nextId = n + 1;
      // 物件（门、箱子）不进先攻；outside = 战斗中加进来、留在战斗外的（以前的事件没有这个字段：照旧进先攻）
      if (s.round !== null && !p.outside && !s.order.includes(cb.id) && cb.base.type !== '物件') {
        const sumIdx = cb.summoner ? s.order.indexOf(cb.summoner) : -1;
        if (sumIdx >= 0) {
          let idx = sumIdx + 1;
          while (idx < s.order.length && s.combatants[s.order[idx]]?.summoner === cb.summoner) idx++;
          s.order.splice(idx, 0, cb.id);
          if (idx <= s.turnIndex) s.turnIndex++;
        } else {
          s.order.push(cb.id);
        }
      }
      break;
    }
    case 'baseRefreshed': {
      const cb = c(p.id as string);
      cb.base = structuredClone(p.base as Combatant['base']);
      cb.name = cb.base.name;
      cb.live.hp = Math.min(cb.live.hp, cb.base.hpMax);
      break;
    }
    case 'sizeChanged': {
      c(p.id as string).base.size = String(p.size);
      break;
    }
    case 'combatantRemoved': {
      const id = p.id as string;
      delete s.combatants[id];
      const i = s.order.indexOf(id);
      if (i >= 0) {
        s.order.splice(i, 1);
        if (i < s.turnIndex) s.turnIndex--;
        if (s.turnIndex >= s.order.length) s.turnIndex = 0;
      }
      for (const [eid, e] of Object.entries(s.effects)) if (e.bearer === id) delete s.effects[eid];
      break;
    }
    case 'combatStarted':
      s.order = (p.order as string[]).slice();
      s.round = 1;
      s.turnIndex = 0;
      break;
    case 'turnChanged':
      s.round = p.round as number;
      s.turnIndex = p.turnIndex as number;
      break;
    case 'orderSet':
      // 战斗中改先攻顺序：turnIndex 跟着正在行动的人走
      s.order = (p.order as string[]).slice();
      s.turnIndex = p.turnIndex as number;
      break;
    case 'combatEnded':
      // 这场结束：先攻顺位和每人的先攻值都清掉，下一场重新掷
      // （以前 order 和 initiative 会留着，下一次战斗直接沿用上一场的顺位）
      for (const id of Object.keys(s.combatants)) s.combatants[id].initiative = null;
      s.order = [];
      s.round = null;
      s.turnIndex = 0;
      break;
    case 'initiativeSet':
      c(p.id).initiative = p.value as number;
      break;
    case 'economyReset':
      c(p.id).economy = structuredClone(p.economy as Economy);
      break;
    case 'economyChanged':
      Object.assign(c(p.id).economy, p.patch as Partial<Economy>);
      break;
    case 'onceUsed':
      c(p.id).economy.once[p.key as string] = p.at as string;
      break;
    case 'hpChanged': {
      const x = c(p.id);
      x.live.hp = p.hp as number;
      x.live.tempHp = p.tempHp as number;
      break;
    }
    case 'deathSavesChanged':
      c(p.id).live.deathSaves = { s: p.s as number, f: p.f as number };
      break;
    case 'stableChanged':
      c(p.id).live.stable = p.stable as boolean;
      break;
    case 'deadChanged':
      c(p.id).live.dead = p.dead as boolean;
      break;
    case 'freeMoveSet': {
      const x = c(p.id);
      if (p.freeMove) x.freeMove = { ...(p.freeMove as NonNullable<Combatant['freeMove']>) };
      else delete x.freeMove;
      break;
    }
    case 'turnLogged':
      c(p.id).turnLog = structuredClone(p.log as TurnLog);
      break;
    case 'wielded':
      c(p.id).live.wield = { ...(c(p.id).live.wield ?? {}), [p.attack as string]: p.held as boolean };
      break;
    case 'resourceUsed':
      c(p.id).live.resourcesUsed[p.resource as string] = p.used as number;
      break;
    case 'slotUsed': {
      const cb = c(p.id);
      const level = p.level as number, used = p.used as number;
      const before = cb.live.slotsUsed[level] ?? 0;
      cb.live.slotsUsed[level] = used;
      // 契约环：记下其中几个是契约位。事件写了 pact = 这次变的是契约位（true）还是普通位（false）；
      // 没写的（老存档、卡上直接改总数）按「用掉先算契约位，恢复也先恢复契约位」猜
      const pact = cb.base.shortRest?.pact;
      if (pact && level === pact.level) {
        const cur = Math.min(before, cb.live.pactUsed ?? Math.min(before, pact.count));
        const next = p.pact === true ? cur + (used - before)
          : p.pact === false ? cur
          : used >= before ? cur + Math.min(used - before, pact.count - cur) : Math.max(0, cur - (before - used));
        cb.live.pactUsed = Math.max(0, Math.min(next, used, pact.count));
      }
      break;
    }
    case 'pactUsed': {
      const cb = c(p.id);
      const level = cb.base.shortRest?.pact?.level;
      cb.live.pactUsed = Math.max(0, Math.min(p.used as number, level ? cb.live.slotsUsed[level] ?? 0 : 0));
      break;
    }
    case 'triggerPref': {
      const k = c(p.id);
      const set = new Set(k.triggerOff ?? []);
      if (p.off) set.add(p.key as string); else set.delete(p.key as string);
      k.triggerOff = [...set];
      break;
    }
    case 'hitDieUsed':
      (c(p.id).live.hitDiceUsed ??= {})[p.faces as number] = p.used as number;
      break;
    case 'heroicInspirationChanged':
      c(p.id).live.heroicInspiration = p.value as boolean;
      break;
    case 'effectApplied': {
      const e = p.effect as ActiveEffect;
      s.effects[e.id] = structuredClone(e);
      // 只靠事件折叠重建状态时，id 计数器也要跟上（事务里分配 id 时已经推进过，这里是兜底）
      const n = Number(/^e(\d+)$/.exec(e.id)?.[1]);
      if (Number.isFinite(n) && s.nextId <= n) s.nextId = n + 1;
      break;
    }
    case 'effectEnded':
      delete s.effects[p.id as string];
      break;
    case 'effectUpdated': {
      const e = s.effects[p.id as string];
      if (e) Object.assign(e, structuredClone(p.patch as Partial<ActiveEffect>));
      break;
    }
    case 'answersRemembered':
      Object.assign(s.answers, p.answers as Record<string, RememberedAnswer>);
      break;
    case 'settingsChanged':
      Object.assign(s.settings, p.patch as Partial<Settings>);
      break;
    default:
      // 叙事事件：不改状态
      break;
  }
}

/** 会改状态的事件类型（审计与测试用：其余类型必须是纯叙事） */
export const STATE_EVENTS = new Set([
  'combatantAdded', 'combatantRemoved', 'baseRefreshed', 'sizeChanged', 'combatStarted', 'turnChanged', 'orderSet', 'combatEnded', 'initiativeSet',
  'economyReset', 'economyChanged', 'onceUsed', 'hpChanged', 'deathSavesChanged', 'stableChanged', 'deadChanged',
  'resourceUsed', 'slotUsed', 'pactUsed', 'hitDieUsed', 'heroicInspirationChanged', 'triggerPref',
  'effectApplied', 'effectEnded', 'effectUpdated', 'entryGranted', 'entryRevoked',
  'answersRemembered', 'settingsChanged', 'turnLogged', 'wielded', 'freeMoveSet',
  'terrainSet', 'zoneCreated', 'zoneMoved', 'zoneEdited', 'zoneRemoved', 'zoneHit', 'zoneMarked',
  'wallsChanged', 'doorSet',
]);
