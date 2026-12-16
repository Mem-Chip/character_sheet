/** 选中的参与者：数值、行动经济、可用动作、效应、手动调整 */
import { setResHidden, useHiddenRes } from '../../lib/hotres';
import { useMemo, useState } from 'react';
import { ABIL_CN, ABILS, type Ability } from '../../../src/expr';
import { SKILLS, type Json } from '../../../src/sheet';
import {
  actionCosts, canPay, concentrationOf, describeCost, effectiveAction, effectiveRange, maxTargets, requiresFails, skillBonus, weaponAction, grantedActions,
  type Action, type Command, type ActiveEffect, type Cost, type Duration, type RuleBook, type Session,
} from '../../../src/combat';
import { Clip, NumInput, Panel, Pips, Stat, Tag, sgn } from '../../components/ui';
import { Term } from '../../components/Term';
import { termOfEffect, termOfKey, termOfResource, type TermRef } from '../../lib/terms';
import { combat, type CombatUi } from '../../lib/combat';
import { getApp } from '../../lib/store';
import { useLibraryVersion } from '../../lib/library';
import type { Engine } from '../../lib/engine';
import { AimBar } from './Hotbar';
import { DAMAGE_TYPES, type Namer } from './shared';
import { isActionKey, nameOfKey } from '../../../src/keys';

export type Group = '武器攻击' | '法术' | '法术（未自动化）' | '特性' | '物品' | '通用动作' | '时机触发';
export const GROUPS: Group[] = ['武器攻击', '法术', '法术（未自动化）', '特性', '通用动作', '时机触发'];

/** 触发时机的说法（「时机到了会问」那一组用） */
const EVENT_CN: Record<string, string> = {
  attackHit: '命中时', attackMissed: '未命中时', d20Rolled: '掷出 d20 后', damageIncoming: '将要受伤时', damageTaken: '受伤后',
  saveForced: '迫使豁免时', saveSucceeded: '豁免成功后', saveFailed: '豁免失败后',
  turnStarted: '回合开始时', turnEnded: '回合结束时', spellCast: '施法后', reducedTo0: '降到 0 时',
  restCompleted: '休息后', leftReach: '离开触及时', initiativeRolled: '掷先攻时',
};

export interface ActItem {
  /** 有动态数据的：useAction 的动作引用；没有的：manual:<法术名> */
  ref: string;
  group: Group;
  name: string;
  sub: string;
  action: Action;
  slot: { min: number; max?: number } | null;
  needsTargets: boolean;
  ok: boolean;
  why: string;
  manual?: { activation: 'action' | 'bonus' | 'reaction' | 'none'; concentration: boolean };
  /** 不能主动点：由窗口触发（偷袭、至圣斩、护盾术……），只是列出来让人知道 */
  passive?: boolean;
  /** 悬浮窗查哪一条 */
  term?: TermRef | null;
  /** 武器：现在拿在手上没有（不在手上的攻击时会顺手拔出，借机攻击用不了）；武器攻击行的 id 在 weaponId */
  held?: boolean;
  weaponId?: string;
}

const TIME_UNIT: Record<string, 'action' | 'bonus' | 'reaction'> = { action: 'action', bonus: 'bonus', reaction: 'reaction' };

const ACT_CN: Record<string, string> = { action: '动作', bonus: '附赠', reaction: '反应', free: '免费', none: '' };


/** 这个动作花的是什么：动作 / 附赠 / 反应 / 免费 / 要很久（分钟级施法）/ 时机到了才问 */
export type CostKind = 'action' | 'bonus' | 'reaction' | 'free' | 'long' | 'trigger';
export const COST_CN: Record<CostKind, string> = { action: '动作', bonus: '附赠动作', reaction: '反应', free: '免费', long: '长时间', trigger: '时机触发' };
export function costKind(it: ActItem, asReaction = false): CostKind {
  if (it.passive) return 'trigger';
  if (it.group === '武器攻击') return asReaction ? 'reaction' : 'action';
  const a = it.action.activation;
  if (a === 'action' || a === 'bonus' || a === 'reaction' || a === 'free') return a;
  if (typeof a === 'object') return 'long';
  for (const c of it.action.cost ?? []) {
    if ('economy' in c) return c.economy === 'bonus' ? 'bonus' : c.economy === 'reaction' ? 'reaction' : c.economy === 'move' ? 'free' : 'action';
  }
  return 'free';
}
/** 动作前面的小图标：● 动作  ▲ 附赠  ◆ 反应  ○ 免费 */
export function CostIcon({ kind }: { kind: CostKind }) {
  return <i className={'cost-ic ' + kind} aria-label={COST_CN[kind]} />;
}

export function actionsFor(s: Session, rules: RuleBook, spells: Json[], id: string): ActItem[] {
  return s.read((tx) => {
    const c = s.state.combatants[id];
    const v = s.view(id);
    const names = v.resourceNames ?? {};
    const inCombat = s.state.round !== null;
    const out: ActItem[] = [];
    for (const row of v.attacks) {
      const can = !c.live.dead && (!inCombat || c.economy.attacksLeft > 0 || c.economy.action > 0);
      out.push({
        ref: `weapon:${row.id}`, group: '武器攻击', name: row.name, term: { kind: 'item', name: row.name }, held: row.held !== false, weaponId: row.id,
        sub: `${sgn(row.bonus)} · ${row.damage} ${row.damageType}${row.mastery ? ` · ${row.mastery}` : ''}`,
        action: weaponAction(row), slot: null, needsTargets: true, ok: can,
        why: can ? '' : c.live.dead ? '已死亡' : '本回合动作与攻击次数已耗尽',
      });
    }
    // 准备了、但规则书里还没有动态数据的法术：可以手动施放（付代价，效果由人处理）
    for (const key of v.sources) {
      if (!/^[^:]+:spell:/.test(key) || rules.entry(key)?.actions?.length) continue;
      const nm = key.slice(key.indexOf(':spell:') + ':spell:'.length);
      const sp = spells.find((x) => x.name === nm);
      const level = Number(sp?.level ?? 1);
      const unit = sp?.time?.[0]?.unit as string | undefined;
      const activation = (unit && TIME_UNIT[unit]) || 'none';
      const concentration = !!sp?.duration?.some((d: Json) => d.concentration);
      const timeText = unit && !TIME_UNIT[unit] ? `${sp.time[0].number ?? ''} ${unit === 'minute' ? '分钟' : unit === 'hour' ? '小时' : unit}` : ACT_CN[activation];
      out.push({
        ref: `manual:${nm}`, group: '法术（未自动化）', name: nm, term: { kind: 'spell', name: nm },
        sub: [level ? `${level} 环` : '戏法', timeText, concentration ? '专注' : ''].filter(Boolean).join(' · '),
        action: { id: 'manual', name: nm, activation, root: [] },
        slot: level > 0 ? { min: level } : null, needsTargets: false,
        ok: !c.live.dead, why: c.live.dead ? '已死亡' : '',
        manual: { activation, concentration },
      });
    }
    // 身上的效应给的动作（专注效应 = 正在施这道法术，给它的后续动作；龙息术给盟友「喷吐」……）
    const granted = new Set(grantedActions(tx, id));
    /** 不专注的法术留下的东西还在不在（身上 / 自己放出去的效应，或自己放的区域）：信仰守卫这类没有专注状态的，靠这个判断 */
    const spellLive = (key: string) =>
      Object.values(s.state.effects).some((e) => (e.bearer === id || e.source === id) && e.key.split('#')[0] === key)
      || Object.values(s.state.zones ?? {}).some((z) => z.source === id && z.entryKey === key);
    const own = new Set(v.sources);
    const offTurn = (a: Action) => inCombat && s.state.order[s.state.turnIndex] !== id && (a.activation === 'action' || a.activation === 'bonus');
    const keys = [...v.sources, ...rules.actionKeys(), ...[...granted].map((r) => r.split('#')[0])];
    const seen = new Set<string>();
    for (const key of keys) {
      const e = rules.entry(key) ?? v.entries?.[key];
      if (!e?.actions?.length || seen.has(key)) continue;
      seen.add(key);
      for (const [i, a] of e.actions.entries()) {
        if (a.trigger) continue;   // 窗口触发的动作列在「时机到了会问」里
        const isGranted = granted.has(`${key}#${a.id}`);
        // 自己不会的条目：只列效应给的那几个动作
        if (!own.has(key) && !isActionKey(key) && !isGranted) continue;
        // 同一条能力里排在后面的动作（移动匕首之云、延长狂暴、收起飞翼……）：条件不满足就不列，免得一直占着位置
        if (i > 0 && requiresFails(tx, id, a)) continue;
        // 法术的后续动作（不花法术位的）：效应给了才列。专注法术靠专注效应给；
        // 不专注的法术数据里没写 grants 的，退一步看这道法术留下的东西还在不在
        if (i > 0 && /:spell:/.test(key) && !isGranted && !(a.cost ?? []).some((k) => 'slot' in k)
          && (e.actions[0].concentration || a.requires === undefined && !spellLive(key))) continue;
        // 瞬发法术：动作法术按附赠动作算代价
        const eff = effectiveAction(tx, id, a);
        const costs = actionCosts(eff);
        const can = canPay(tx, id, costs);
        const slotCost = (a.cost ?? []).find((k): k is Extract<Cost, { slot: unknown }> => 'slot' in k);
        const slotBlocked = inCombat && (a.tags ?? []).includes('spell') && !!slotCost && c.economy.slotSpellCast;
        const ok = can && !slotBlocked;
        const group: Group = (a.tags ?? []).includes('spell') ? '法术' : (a.tags ?? []).includes('item') ? '物品' : isActionKey(key) ? '通用动作' : '特性';
        const act = typeof eff.activation === 'string' ? ACT_CN[eff.activation] + (eff !== a ? '（瞬发）' : '') : '';
        const t = a.targeting;
        // free:<res>:<spellKey> 的悬浮查词指向原法术键
        const termKey = key.startsWith('free:') ? key.slice(key.indexOf(':', 5) + 1) : key;
        out.push({
          ref: `${key}#${a.id}`, group, name: a.name, term: termOfKey(termKey),
          sub: [act, ...(a.cost ?? []).map((k) => describeCost(k, names)), a.concentration ? '专注' : ''].filter(Boolean).join(' · '),
          action: a, slot: slotCost?.slot ?? null,
          needsTargets: !!t && (t.type === 'creature' || t.type === 'area'),
          ok,
          why: ok ? '' : slotBlocked ? '本回合已消耗过法术位（免法术位法术不受限制；可在动作经济栏点击重置）' : offTurn(a) ? '非当前角色的回合（回合外仅可使用反应）' : `资源不足：${costs.map((k) => describeCost(k, names)).join('、')}`,
        });
      }
    }
    // 时机能力：常驻的触发器 + 窗口触发的动作
    for (const key of new Set(v.sources)) {
      const e = rules.entry(key) ?? v.entries?.[key];
      if (!e || e.automation === 'manual') continue;
      const timed = [
        ...(e.triggers ?? []).map((t) => ({ id: t.id, name: t.label ?? e.name ?? t.id, on: t.on, cost: t.cost ?? [], action: null as Action | null })),
        ...(e.actions ?? []).filter((a) => a.trigger).map((a) => ({ id: a.id, name: a.name, on: a.trigger!.on, cost: actionCosts(a), action: a })),
      ];
      for (const t of timed) {
        const on = [t.on].flat().map((x) => EVENT_CN[x] ?? x).join(' / ');
        const ok = canPay(tx, id, t.cost);
        out.push({
          ref: `${key}~${t.id}`, group: '时机触发', name: t.name,
          sub: [on, ...t.cost.map((k) => describeCost(k, names))].filter(Boolean).join(' · '),
          action: t.action ?? { id: t.id, name: t.name, activation: 'none', root: [] },
          slot: null, needsTargets: false, ok, why: ok ? '' : '当前资源不足', passive: true,
        });
      }
    }
    return out;
  });
}

function durText(d: Duration, e: ActiveEffect): string {
  const parts: string[] = [];
  if (d.rounds) parts.push(`${d.rounds} 轮`);
  if (d.minutes) parts.push(`${d.minutes} 分钟`);
  if (d.hours) parts.push(`${d.hours} 小时`);
  if (d.days) parts.push(`${d.days} 天`);
  if (d.until) parts.push(`到${d.until.of === 'bearer' ? '自己' : '来源'}${d.until.nth && d.until.nth > 1 ? `第 ${d.until.nth} 个` : '下个'}回合${d.until.at === 'turnStart' ? '开始' : '结束'}`);
  if (d.saveEnds) parts.push(`每回合${d.saveEnds.at === 'turnStart' ? '开始' : '结束'}${ABIL_CN[d.saveEnds.ability]}豁免`);
  if (d.manual) parts.push('直到移除');
  if (e.link) parts.push('随专注');
  if (e.timing.ticks && d.rounds) parts.push(`已过 ${e.timing.ticks}`);
  return parts.join('，');
}

export function Actor({ s, ui, engine, name }: { s: Session; ui: CombatUi; engine: Engine; name: Namer }) {
  const id = ui.selected && s.state.combatants[ui.selected] ? ui.selected : null;
  // 自制法术的记录来自资料库：库取回来 / 改了要重算
  const libV = useLibraryVersion();
  const spells: Json[] = useMemo(() => engine.env.store.spellsAny, [engine, ui.version, libV]);
  const items = useMemo(
    () => (id ? actionsFor(s, engine.rules, spells, id) : []),
    [s, s.state, s.state.seq, engine.rules, spells, id, ui.version],
  );
  const [slotPick, setSlotPick] = useState<Record<string, number>>({});
  const [asReaction, setAsReaction] = useState(false);
  const [amt, setAmt] = useState(5);
  const [dtype, setDtype] = useState('钝击');
  const [cond, setCond] = useState('');
  const [mark, setMark] = useState('');
  const [roll, setRoll] = useState<{ kind: 'check' | 'save'; ability: Ability; skill: string; dc: string; note: string }>({ kind: 'save', ability: 'dex', skill: '', dc: '', note: '' });
  const hiddenRes = useHiddenRes(id ?? '');

  if (!id) return <Panel title="行动"><div className="empty">请从左侧列表选择一位参与者。</div></Panel>;

  const c = s.state.combatants[id];
  const v = s.view(id);
  const inCombat = s.state.round !== null;
  const isTurn = inCombat && s.state.order[s.state.turnIndex] === id;
  const effects = Object.values(s.state.effects).filter((e) => e.bearer === id).sort((a, b) => a.appliedSeq - b.appliedSeq);

  // 玩家看怪物：只看得到外表 —— 体型、伤势、身上的状态
  if (combat.isSecret(id) || combat.isHidden(id)) {
    return (
      <Panel title={<>{c.name} <span className="faint small">{v.size} {v.type}</span></>} aside={isTurn ? <Tag tone="accent">当前回合</Tag> : undefined}>
        <div className="stack">
          <div className="muted small">{c.live.dead ? '已死亡' : c.live.hp <= 0 ? '倒地' : c.live.hp >= v.hpMax ? '完好' : c.live.hp * 2 <= v.hpMax ? '浴血' : '受伤'}</div>
          {effects.length > 0 && (
            <div className="row">
              {effects.map((e) => {
                const t = termOfEffect(e);
                const txt = e.key === 'concentration' ? `专注：${e.name}` : e.name;
                return <Tag key={e.id}>{t ? <Term {...t}>{txt}</Term> : txt}</Tag>;
              })}
            </div>
          )}
          <div className="tiny faint">详细数值仅 DM 可见。</div>
        </div>
      </Panel>
    );
  }
  const conc = s.read((tx) => concentrationOf(tx, id));
  const conditions = engine.rules.conditionKeys();
  const tnames = ui.targets.map(name);

  const slotsFor = (min: number, max = 9) => freeSlots(s, id, min, max);
  const use = (it: ActItem) => runAction(s, ui, id, it, slotPick[it.ref], asReaction);

  const econ = c.economy;
  const formEff = effects.find((e) => !e.suppressed && e.form);
  return (
    <div className="stack">
      <Panel
        title={<>{c.name} <span className="faint small">{c.summoner ? `召唤自 ${name(c.summoner)}` : c.kind === 'pc' ? '角色' : c.kind === 'npc' ? 'NPC' : '怪物'} · {v.size} {v.type}{formEff?.form ? `（形态：${formEff.form.name}）` : ''}</span></>}
        aside={<>
          {isTurn && <Tag tone="accent">当前回合</Tag>}
          {formEff?.form && combat.canControl(id) && (
            <button className="btn sm" onClick={() => combat.dispatch({ type: 'removeEffect', id: formEff.id })} title="提前解除荒野形态">解除变形</button>
          )}
          {!c.summoner && combat.canControl(id) && (
            <button className="btn sm" onClick={() => combat.openSummon(id)} title="为该角色添加召唤物、魔宠或伙伴（同阵营，紧随其后行动）">+ 召唤物</button>
          )}
          {/* 战斗 → 卡是自动的（生命值、法术位、资源、死亡豁免）；卡 → 战斗要点这个（升级、换装备之后） */}
          {ui.links[id] && getApp().cards[ui.links[id]] && combat.canControl(id) && (
            <button className="btn sm" onClick={() => void combat.refreshFromCard(engine, id)} title="根据最新人物卡同步属性与能力（保留当前生命值与已用次数，记录至日志且可撤销）">从人物卡刷新</button>
          )}
          <button className="btn ghost sm danger" onClick={() => { if (confirm(`从本场遭遇中移除「${c.name}」？`)) combat.dispatch({ type: 'removeCombatant', id }); }}>移出</button>
        </>}
        flush
      >
        <div className="stats" style={{ border: 0, borderRadius: 0 }}>
          <Stat k="护甲等级" v={v.ac} s={v.ac !== c.base.ac ? `基础 ${c.base.ac}` : undefined} />
          <Stat k="生命值" v={<>{c.live.hp}<small>/{v.hpMax}</small></>} s={c.live.tempHp ? `临时 ${c.live.tempHp}` : undefined} />
          {/* 战斗中主数字是这回合还能走多远（疾走之后会比速度多），速度放在下面 */}
          {inCombat
            ? <Stat k="剩余移动" v={<>{econ.move}<small>尺</small></>} s={`速度 ${v.speed} 尺${otherSpeeds(v.speeds)}`} />
            : <Stat k="速度" v={<>{v.speed}<small>尺</small></>} s={otherSpeeds(v.speeds).replace(/^ · /, '') || undefined} />}
          <Stat k="先攻" v={c.initiative ?? sgn(v.initiative)} s={c.initiative != null ? `加值 ${sgn(v.initiative)}` : undefined} />
          {v.spell && <Stat k="法术 DC" v={v.spell.dc} s={`攻击 ${sgn(v.spell.atk)}`} />}
        </div>
        {inCombat && (
          <div className="econ">
            <span className={'eco' + (econ.action ? ' on' : '')}>动作</span>
            <span className={'eco' + (econ.bonus ? ' on' : '')}>附赠</span>
            <span className={'eco' + (econ.reaction ? ' on' : '')}>反应</span>
            {econ.attacksLeft > 0 && <span className="eco on">剩余攻击 {econ.attacksLeft} 次</span>}
            {econ.slotSpellCast && (
              <button
                className="eco" style={{ cursor: combat.canControl(id) ? 'pointer' : 'default' }}
                disabled={!combat.canControl(id)}
                title="2024 规则：每回合至多消耗 1 个法术位施法。点击可手动清除此限制（房规或特殊裁定）"
                onClick={() => combat.dispatch({ type: 'setEconomy', id, patch: { slotSpellCast: false } })}
              >本回合已用法术位施法 ✕</button>
            )}
          </div>
        )}
        {c.live.hp === 0 && !c.live.dead && c.kind === 'pc' && (
          <div className="econ dangerline">死亡豁免：成功 {c.live.deathSaves.s} / 失败 {c.live.deathSaves.f}{c.live.stable ? '（已稳定）' : ''}</div>
        )}
      </Panel>

      <Panel
        title="动作"
        aside={<span className="small">{tnames.length ? <>目标：{tnames.join('、')} <button className="btn ghost sm" onClick={combat.clearTargets}>清空</button></> : '未选目标'}</span>}
        flush
      >
        <AimBar ui={ui} name={name} />
        {GROUPS.map((g) => {
          const list = items.filter((x) => x.group === g);
          if (!list.length) return null;
          return (
            <div key={g} className="actgroup">
              <div className="gh">
                {g}
                {g === '武器攻击' && (
                  <label className="tiny faint" style={{ marginLeft: 'auto' }}>
                    <input type="checkbox" checked={asReaction} onChange={(e) => setAsReaction(e.target.checked)} /> 作为反应攻击（借机攻击）
                  </label>
                )}
              </div>
              {list.map((it) => {
                const avail = it.slot ? slotsFor(it.slot.min, it.slot.max) : [];
                return (
                  <div key={it.ref} className={'act' + (it.ok ? '' : ' no')} title={it.term ? undefined : it.why || it.action.text || undefined}>
                    <CostIcon kind={costKind(it, asReaction)} />
                    {it.passive
                      ? <span className="passive-name">{it.term ? <Term {...it.term}>{it.name}</Term> : it.name}</span>
                      : <button className="btn sm" onClick={() => use(it)}>{it.term ? <Term {...it.term} inButton>{it.name}</Term> : it.name}</button>}
                    <span className="small muted">{it.sub}</span>
                    {it.slot && !it.passive && (
                      avail.length
                        ? (
                          <select className="slotsel" value={slotPick[it.ref] ?? avail[0]} onChange={(e) => setSlotPick({ ...slotPick, [it.ref]: Number(e.target.value) })} aria-label="法术位环阶">
                            {avail.map((L) => <option key={L} value={L}>{L} 环</option>)}
                          </select>
                        )
                        : <span className="tiny faint">无可用法术位</span>
                    )}
                    {!it.ok && <span className="tiny faint">{it.why}</span>}
                    {it.weaponId && combat.canControl(id) && (
                      <button className="btn ghost sm" style={{ marginLeft: 'auto' }} title={it.held ? '收起武器（收起后无法用于借机攻击）' : '持握武器（攻击时也会自动拔出）'}
                        onClick={() => combat.dispatch({ type: 'wield', id, attack: it.weaponId!, held: !it.held })}>{it.held ? '收起' : '拔出'}</button>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
        {!items.length && <div className="empty">暂无可用动作。</div>}
      </Panel>

      <Panel title="效应与状态" flush>
        {effects.length === 0 && <div className="empty" style={{ padding: '8px 12px' }}>暂无效应或状态。</div>}
        {effects.map((e) => {
          const t = termOfEffect(e);
          const label = e.key === 'concentration' ? `专注：${e.name}` : e.form ? `${e.name}（${e.form.name}）` : e.name;
          return (
            <div key={e.id} className="effrow">
              <span className={'nm' + (e.suppressed ? ' faint' : '')}>{t ? <Term {...t}>{label}</Term> : label}</span>
              <span className="tiny faint">{[e.source && e.source !== id ? `来自 ${name(e.source)}` : '', durText(e.duration, e), e.suppressed ? '被压制' : ''].filter(Boolean).join(' · ')}</span>
              <span style={{ flex: 1 }} />
              {e.key === 'concentration'
                ? <button className="btn ghost sm" onClick={() => combat.dispatch({ type: 'endConcentration', id })}>终止专注</button>
                : <>
                  {/* 按等级叠的（力竭）：直接加一级 / 减一级，减到 0 就没了 */}
                  {typeof e.state?.level === 'number' && <>
                    <b className="small">{e.state.level} 级</b>
                    <button className="btn sm" onClick={() => combat.dispatch({ type: 'setEffectLevel', id: e.id, level: Number(e.state.level) - 1 })} title="降低 1 级（降至 0 时移除）">−</button>
                    <button className="btn sm" onClick={() => combat.dispatch({ type: 'setEffectLevel', id: e.id, level: Number(e.state.level) + 1 })} title="增加 1 级">＋</button>
                  </>}
                  <button className="btn ghost sm" onClick={() => combat.dispatch({ type: 'removeEffect', id: e.id })} title="移除效应">移除</button>
                </>}
            </div>
          );
        })}
        <div className="effrow">
          <select value={cond} onChange={(e) => setCond(e.target.value)} aria-label="状态">
            <option value="">施加状态…</option>
            {conditions.map((k) => <option key={k} value={k}>{nameOfKey(k)}</option>)}
          </select>
          <button className="btn sm" disabled={!cond} onClick={() => { combat.dispatch({ type: 'applyEffect', to: id, template: cond }); setCond(''); }}>施加</button>
          <span style={{ width: 8 }} />
          <input value={mark} onChange={(e) => setMark(e.target.value)} placeholder="自定义标记" style={{ width: 110 }} />
          <button className="btn sm" disabled={!mark.trim()} onClick={() => {
            combat.dispatch({ type: 'applyEffect', to: id, name: mark.trim(), inline: { name: mark.trim(), tags: ['manual'] }, duration: { manual: true } });
            setMark('');
          }}>添加</button>
          {conc && <span className="tiny faint">正在专注：{conc.name}</span>}
        </div>
      </Panel>

      <Panel title="手动调整" aside={<span className="tiny">操作将记录至日志并支持撤销</span>}>
        <div className="row">
          <NumInput min={0} value={amt} onChange={setAmt} aria-label="数值" />
          <select value={dtype} onChange={(e) => setDtype(e.target.value)} aria-label="伤害类型">
            {DAMAGE_TYPES.map((t) => <option key={t}>{t}</option>)}
          </select>
          <button className="btn sm" onClick={() => combat.dispatch({ type: 'damage', id, amount: amt, damageType: dtype })} title="按完整规则结算：抗性、临时生命值、专注检定与倒地">伤害</button>
          <button className="btn sm" onClick={() => combat.dispatch({ type: 'heal', id, amount: amt })}>治疗</button>
          <button className="btn sm" onClick={() => combat.dispatch({ type: 'tempHp', id, amount: amt })}>临时生命值</button>
          <button className="btn ghost sm" onClick={() => combat.dispatch({ type: 'adjustHp', id, set: amt })} title="直接修改生命值，不触发规则结算">设为</button>
        </div>
        <hr className="rule" />
        <div className="row">
          <button className={'btn sm' + (roll.kind === 'save' ? ' on' : '')} onClick={() => setRoll({ ...roll, kind: 'save', skill: '' })}>豁免</button>
          <button className={'btn sm' + (roll.kind === 'check' ? ' on' : '')} onClick={() => setRoll({ ...roll, kind: 'check' })}>检定</button>
          <select value={roll.ability} onChange={(e) => setRoll({ ...roll, ability: e.target.value as Ability })} aria-label="属性">
            {ABILS.map((a) => <option key={a} value={a}>{ABIL_CN[a]} {sgn(roll.kind === 'save' ? v.save[a] : v.mod[a])}</option>)}
          </select>
          {roll.kind === 'check' && c.kind === 'pc' && (
            <select
              value={roll.skill}
              onChange={(e) => {
                const sk = e.target.value;
                const found = SKILLS.find(([, cn]) => cn === sk);
                setRoll({ ...roll, skill: sk, ability: found ? found[2] : roll.ability });
              }}
              aria-label="技能"
            >
              <option value="">（不使用技能）</option>
              {SKILLS.map(([, cn, ab]) => <option key={cn} value={cn}>{cn} {sgn(skillBonus(v, cn, ab))}</option>)}
            </select>
          )}
          <input type="number" placeholder="DC" value={roll.dc} onChange={(e) => setRoll({ ...roll, dc: e.target.value })} aria-label="DC" style={{ width: 62 }} />
          <input type="text" placeholder="说明（可选）" value={roll.note} onChange={(e) => setRoll({ ...roll, note: e.target.value })} aria-label="检定说明" style={{ width: 110 }} />
          <button className="btn sm" onClick={() => {
            const note = roll.note.trim();
            const base = `${ABIL_CN[roll.ability]}${roll.skill ? `（${roll.skill}）` : ''}${roll.kind === 'save' ? '豁免' : '检定'}`;
            combat.dispatch({
              type: 'roll', roller: id, kind: roll.kind, ability: roll.ability, skill: roll.skill || undefined,
              dc: roll.dc ? Number(roll.dc) : undefined,
              ...(note ? { label: `${base} · ${note}` } : {}),
            });
          }}>掷骰</button>
        </div>
      </Panel>

      {(v.notes?.length ?? 0) > 0 && (
        <Panel title="需手动处理的能力" aside={<span className="tiny">以下能力不自动结算，请参照原文执行</span>}>
          {v.notes!.map((n, i) => (
            <details key={i} className="note-ab">
              <summary><span className="faint tiny">{n.group}</span> {n.name}</summary>
              <div className="small">{n.text}</div>
            </details>
          ))}
        </Panel>
      )}
      {(Object.keys(v.resources).length > 0 || Object.keys(v.slots).length > 0 || Object.keys(v.hitDice ?? {}).length > 0 || c.kind === 'pc') && (
        <Panel
          title="资源与休息"
          aside={<>
            {combat.canControl(id) && (
              <>
                <button className="btn sm" onClick={() => combat.dispatch({ type: 'rest', kind: 'short', ids: [id] })} title="恢复短休资源与契约法术位，可在下方消耗生命骰恢复生命值">短休</button>
                <button className="btn sm" onClick={() => combat.dispatch({ type: 'rest', kind: 'long', ids: [id] })} title="恢复全部生命值、法术位、资源与生命骰，并降低 1 级力竭">长休</button>
              </>
            )}
            <span className="tiny">点击方格手动调整（记录至日志）</span>
          </>}
          flush
        >
          <table className="rows">
            <tbody>
              {Object.entries(v.hitDice ?? c.base.hitDice ?? {}).filter(([, n]) => n > 0).map(([faces, n]) => {
                const f = Number(faces);
                const used = c.live.hitDiceUsed?.[f] ?? 0;
                const left = Math.max(0, n - used);
                return (
                  <tr key={'hd' + f}>
                    <td>
                      d{f} 生命骰
                      {combat.canControl(id) && (
                        <button
                          className="btn sm" style={{ marginLeft: 8 }}
                          disabled={left <= 0 || c.live.dead}
                          onClick={() => combat.dispatch({ type: 'spendHitDie', id, faces: f })}
                          title={`消耗 1 颗 d${f} 生命骰，掷 1d${f} + 体质调整值（${sgn(v.mod.con)}）恢复生命值`}
                        >消耗 1 颗</button>
                      )}
                    </td>
                    <td className="r"><Usage max={n} used={used} onChange={(u) => combat.dispatch({ type: 'setUsage', id, hitDie: f, used: u })} /></td>
                  </tr>
                );
              })}
              {Object.entries(v.slots).filter(([, n]) => n > 0).map(([L, n]) => (
                <tr key={'s' + L}>
                  <td>{L} 环法术位</td>
                  <td className="r"><Usage max={n} used={c.live.slotsUsed[Number(L)] ?? 0} onChange={(used) => combat.dispatch({ type: 'setUsage', id, slot: Number(L), used })} /></td>
                </tr>
              ))}
              {Object.entries(v.resources).map(([k, n]) => {
                const tr = termOfResource({ key: k, name: (v.resourceNames ?? {})[k] ?? k });
                const label = (v.resourceNames ?? {})[k] ?? k;
                return (
                  <tr key={'r' + k}>
                    <td>
                      {tr ? <Term {...tr} inButton><Clip text={label} /></Term> : <Clip text={label} />}
                      {hiddenRes.includes(k) && <button className="btn ghost sm" onClick={() => setResHidden(id, k, false)} title="恢复显示至人物框">恢复显示</button>}
                    </td>
                    <td className="r"><Usage max={n} used={c.live.resourcesUsed[k] ?? 0} onChange={(used) => combat.dispatch({ type: 'setUsage', id, resource: k, used })} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Panel>
      )}
    </div>
  );
}

/** 次数：少的画方格，多的（圣疗能量池 30 点）用数字框改「剩余」 */
export function Usage({ max, used, onChange }: { max: number; used: number; onChange: (used: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  if (max <= 12) return <Pips max={max} used={used} onChange={onChange} />;
  // 改完（回车 / 离开输入框）才记一笔，不是每敲一个数字记一笔
  const commit = () => {
    if (draft === null) return;
    const left = Number(draft);
    setDraft(null);
    if (draft !== '' && Number.isFinite(left) && max - left !== used) onChange(Math.max(0, Math.min(max, max - Math.floor(left))));
  };
  return (
    <span className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
      <span className="tiny faint">剩</span>
      <input
        type="number" min={0} max={max} value={draft ?? String(max - used)} aria-label="剩余"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') commit(); }}
      />
      <span className="tiny faint num">/ {max}</span>
    </span>
  );
}

/** 还有剩的法术位（环阶从低到高） */
export function freeSlots(s: Session, id: string, min: number, max = 9): number[] {
  const c = s.state.combatants[id];
  const v = s.view(id);
  return Object.keys(v.slots).map(Number)
    .filter((L) => L >= min && L <= max && (v.slots[L] ?? 0) - (c.live.slotsUsed[L] ?? 0) > 0).sort((a, b) => a - b);
}

/** 执行一个动作。slotLevel 没给或者用不了 → 用最低的可用环阶 */
const SPEED_CN: Record<string, string> = { fly: '飞行', climb: '攀爬', swim: '游泳', burrow: '掘穴' };
/** 步行以外的速度：「 · 飞行 60 · 游泳 30」（没有就是空串） */
const otherSpeeds = (sp: Record<string, number> | undefined) =>
  Object.entries(sp ?? {}).map(([m, n]) => ` · ${SPEED_CN[m] ?? m} ${n}`).join('');

/** 射程（尺）：触及 / 触及范围 = 5 尺；自身或没写 = 不查 */
const rangeOf = (r: number | 'touch' | 'self' | 'reach' | undefined): number | null =>
  typeof r === 'number' ? r : r === 'touch' || r === 'reach' ? 5 : null;

export function runAction(s: Session, ui: CombatUi, id: string, it: ActItem, slotPick?: number, asReaction = false): void {
  // 付不起代价的动作也能点：DM 可以强制执行（不检查代价和次数）
  const force = !it.ok;
  if (force && !confirm(`${it.why}。\n是否仍由 DM 强制执行？（将跳过资源与条件检查）`)) return;
  let slotLevel: number | undefined;
  if (it.slot) {
    const avail = freeSlots(s, id, it.slot.min, it.slot.max);
    slotLevel = slotPick && avail.includes(slotPick) ? slotPick : avail[0];
  }
  if (it.manual) {
    if (it.slot && slotLevel === undefined && !force) { combat.toast(`暂无可用的 ${it.slot.min} 环或更高环阶法术位。`); return; }
    combat.dispatch({
      type: 'manualCast', actor: id, spell: it.name, slotLevel,
      activation: it.manual.activation, concentration: it.manual.concentration, targets: ui.targets, force: force || undefined,
    });
    return;
  }
  const cmd: Extract<Command, { type: 'useAction' }> = {
    type: 'useAction', actor: id, action: it.ref,
    targets: it.needsTargets ? ui.targets : [id],
    slotLevel,
    options: asReaction && it.group === '武器攻击' ? { as: 'reaction' } : undefined,
    force: force || undefined,
  };
  const tags = it.action.tags ?? [];
  if (tags.includes('wildshape') || tags.includes('familiar')) {
    combat.startFormPick({ actor: id, kind: tags.includes('familiar') ? 'familiar' : 'wildshape', name: it.name, cmd });
    return;
  }
  // 要目标的：进选目标模式，在地图 / 先攻条上点人，再确认
  if (it.needsTargets) {
    const t = it.action.targeting;
    const { max, range } = s.read((tx) => ({
      max: t?.type === 'creature' ? maxTargets(tx, id, it.action, slotLevel) : null,
      // 射程：远程法术这类效应会改法术的射程（引擎算，界面照着筛）
      range: effectiveRange(tx, id, it.action) ?? rangeOf(t?.range),
    }));
    const area = t?.type === 'area' && t.area
      // 锥和线都从施法者身上出发（数据里个别写了数字射程的也是）
      ? { area: t.area, self: t.range === 'self' || t.area.shape === 'cone' || t.area.shape === 'line' }
      : undefined;
    combat.startAim({ actor: id, ref: it.ref, name: it.name, max, repeat: !!t?.repeat, cmd, range, area });
    return;
  }
  combat.dispatch(cmd);
}
