/**
 * 地图布局底部的行动栏：选中者的状态 | 动作 | 结束回合。
 * 中间的动作按**花什么**分三列（动作 / 附赠 / 反应·免费·其他），用掉的那列变灰 —— 玩家想的是「我还剩什么」，不是「这是武器还是特性」。
 * 上面一条可收起的快捷栏：右键任何动作钉上去，数字键 1～9 直接用；同一条上显示当前目标。
 * 只放每回合都用的东西；效应、手动调整、资源明细在「详情」抽屉里（完整的 Actor 面板）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ABILS, ABIL_CN, SKILLS, type Json } from '../../../src/sheet';
import { skillBonus, type Session } from '../../../src/combat';
import { Term } from '../../components/Term';
import { termOfEffect, termOfKey, termOfResource } from '../../lib/terms';
import { combat, type CombatUi } from '../../lib/combat';
import { setResHidden, useHiddenRes } from '../../lib/hotres';
import { togglePin, usePins, useQuickOpen } from '../../lib/hotpin';
import { Clip, sgn } from '../../components/ui';
import type { Engine } from '../../lib/engine';
import { CostIcon, actionsFor, costKind, freeSlots, runAction, type ActItem, type Group } from './Actor';
import { woundOf } from './Initiative';
import { ManagePanel } from './Manage';
import { effectLabel } from './shared';
import type { Namer } from './shared';

const ECON_CN = { action: '动作', bonus: '附赠', reaction: '反应' } as const;

/** 行动栏里的一个按钮：一个动作；武器攻击在「反应」那列再出现一次（r = 用反应打，借机攻击） */
interface Entry { it: ActItem; r: boolean; key: string }
type Col = 'action' | 'bonus' | 'other';
/** 放哪一列：花动作 / 花附赠 / 其余（反应、免费、要花好几轮的、时机到了会问的） */
const colOf = (e: Entry): Col => {
  const k = costKind(e.it, e.r);
  return k === 'action' ? 'action' : k === 'bonus' ? 'bonus' : 'other';
};
/** 动作那列里收进「更多」的：疾走、撤离这类通用动作 */
const isGeneral = (it: ActItem) => it.group === ('通用动作' satisfies Group);

/** 选目标模式的条：选了谁（可重复的显示 ×N）、还能选几个、确认 / 取消 */
export function AimBar({ ui, name }: { ui: CombatUi; name: Namer }) {
  const a = ui.aim;
  if (!a) return null;
  const counts = new Map<string, number>();
  for (const p of a.picks) counts.set(p, (counts.get(p) ?? 0) + 1);
  return (
    <div className="aimbar">
      <div className="aim-head">
        <b className="serif">「{a.name}」选目标</b>
        <span className="num">{a.picks.length}{a.max != null ? ` / ${a.max}` : ''}</span>
        <span className="tiny faint">
          {a.area
            ? `在地图上点一下放范围${a.area.self ? (a.area.area.shape === 'emanation' || a.area.area.shape === 'sphere' || a.area.area.shape === 'cylinder' ? '（以你为中心）' : '（从你身上出发，跟着鼠标转向）') : ''}，圈里的人自动选中；先攻条里点人可以加减`
            : `${a.repeat ? '同一个可以选好几次 · ' : ''}点棋子或先攻条里的人加进来，右键去掉${a.max != null && a.max > 1 ? '；可以少选' : ''}`}
          {a.range != null && !a.area?.self ? ` · 射程 ${a.range} 尺` : ''}
        </span>
      </div>
      <div className="aim-picks">
        {[...counts].map(([id, n]) => (
          <button key={id} className="tag" onClick={() => combat.aimUnpick(id)} title="去掉一个">{combat.isHidden(id) ? '看不见的东西' : name(id)}{n > 1 ? ` ×${n}` : ''} ✕</button>
        ))}
        {!a.picks.length && <span className="faint small">还没选。</span>}
        <span style={{ flex: 1 }} />
        <button className="btn sm" onClick={combat.aimCancel}>取消</button>
        <button className="btn primary" disabled={!a.picks.length && !a.placed} onClick={combat.aimConfirm}>确认{a.cmd.type === 'useAction' && a.cmd.slotLevel ? `（${a.cmd.slotLevel} 环）` : ''}</button>
      </div>
    </div>
  );
}

export function Hotbar({ s, ui, engine, name, onDetail, turnButton, collapsed, onToggle }: {
  s: Session; ui: CombatUi; engine: Engine; name: Namer; onDetail: () => void; turnButton: React.ReactNode; collapsed: boolean; onToggle: () => void;
}) {
  const id = ui.selected && s.state.combatants[ui.selected] && !combat.isHidden(ui.selected) ? ui.selected : null;
  const spells: Json[] = useMemo(() => [...engine.env.store.spellsAll, ...[...engine.env.store.bookSpells.values()].flat()], [engine, ui.version]);
  const items = useMemo(() => (id && !combat.isSecret(id) ? actionsFor(s, engine.rules, spells, id) : []), [s, engine.rules, spells, id, ui.version]);
  /** 升环：点左边的法术位选一个环阶，下一个法术就按这一环放（放完回到默认的最低环）；换人就清掉 */
  const [castAt, setCastAt] = useState<{ id: string; L: number } | null>(null);
  // 快捷栏：按角色名存（换一场遭遇照样在）
  const who = id ? s.state.combatants[id]?.name ?? id : '';
  const pins = usePins(who);
  const [quickOpen, setQuickOpen] = useQuickOpen();
  /** 数字键 1～9 触发快捷栏第几个；每次画的时候更新成当前这一份 */
  const fireQuick = useRef<(n: number) => boolean>(() => false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || !/^[1-9]$/.test(e.key)) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input, textarea, select, [contenteditable="true"]'))) return;
      // 有弹窗 / 对话框开着时不抢键
      if (document.querySelector('.overlay, .dialog:not(.docked)')) return;
      if (fireQuick.current(Number(e.key) - 1)) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // 收起 / 没选人 / 看的是别人的怪物时没有快捷栏：先清掉，免得按键触发上一个人的动作
  fireQuick.current = () => false;
  /** 快速掷骰面板（在详情/收起处切换）：怪物可选 6 围检定/豁免，玩家额外可选 18 项技能检定 */
  const [quickRoll, setQuickRollState] = useState(false);
  /** 资源 / 触发面板（和快速掷骰互斥，占动作区） */
  const [manage, setManageState] = useState(false);
  const setQuickRoll = (on: boolean) => { setQuickRollState(on); if (on) setManageState(false); };
  const setManage = (on: boolean) => { setManageState(on); if (on) setQuickRollState(false); };
  const [rollTab, setRollTab] = useState<'abil' | 'skill'>('abil');
  const [rollDc, setRollDc] = useState('');
  const hiddenRes = useHiddenRes(id ?? '');

  const fold = <button className="btn ghost sm hot-fold" onClick={onToggle} title={collapsed ? '展开行动栏' : '收起行动栏'}>{collapsed ? '展开' : '收起'}</button>;
  // 收起：一行，只剩名字、生命值和结束回合
  if (collapsed) {
    const c0 = id ? s.state.combatants[id] : null;
    const secret = !!id && combat.isSecret(id);
    const canRoll = !!id && !secret && combat.canControl(id);
    return (
      <div className="hotbar folded">
        <div className="hot-fold-row">
          {c0 ? <><b className="serif">{c0.name}</b>{!secret && <span className="num">{c0.live.hp}/{s.view(id!).hpMax}</span>}</> : <span className="muted small">没选中人</span>}
          <span style={{ flex: 1 }} />
          {turnButton}
          {canRoll && <button className="btn sm" onClick={() => { setQuickRoll(true); onToggle(); }} title="展开行动栏并进行快速掷骰">快速掷骰</button>}
          {c0 && <button className="btn sm" onClick={onDetail} title="效应、手动调整、资源明细、检定">详情</button>}
          {fold}
        </div>
      </div>
    );
  }

  if (!id) return <div className="hotbar"><div className="hot-empty muted small">点地图上的棋子或者先攻条里的人，选中谁就在这里操作谁。</div><div className="hot-end">{turnButton}{fold}</div></div>;

  const c = s.state.combatants[id];
  const v = s.view(id);
  const inCombat = s.state.round !== null;
  const effects = Object.values(s.state.effects).filter((e) => e.bearer === id);
  const mine = combat.canControl(id);
  const r = ui.remote;
  // 玩家看自己的角色不用再写名字（先攻条里有）；DM 换着操作好几个，要写
  const showName = !r || r.role === 'dm' || !mine;

  const effTags = effects.length > 0 && (
    <div className="hot-effects">
      {effects.map((e) => {
        const t = termOfEffect(e);
        if (e.key === 'concentration') {
          return (
            <span key={e.id} className="tag accent">
              {t ? <Term {...t}>专注·{e.name}</Term> : `专注·${e.name}`}
              {combat.canControl(id) && <button className="tag-x" title="结束专注" onClick={() => combat.dispatch({ type: 'endConcentration', id })}>✕</button>}
            </span>
          );
        }
        if (e.form) {
          return (
            <span key={e.id} className="tag accent">
              {t ? <Term {...t}>{e.name}·{e.form.name}</Term> : `${e.name}·${e.form.name}`}
              {combat.canControl(id) && <button className="tag-x" title="解除变形" onClick={() => combat.dispatch({ type: 'removeEffect', id: e.id })}>✕</button>}
            </span>
          );
        }
        // 「睡眠术：失能」显示成失能（悬停看状态原文），来源小字（悬停看来源法术原文）
        const lb = effectLabel(e.name);
        // DM 手动挂的（/mod、/cond）：点 ✕ 拿掉
        const x = (!r || r.role === 'dm') && (e.origin?.kind === 'manual' || e.origin?.kind === 'condition')
          ? <button className="tag-x" title="去掉这个效应" onClick={() => combat.dispatch({ type: 'removeEffect', id: e.id })}>✕</button> : null;
        if (lb.cond) return <span key={e.id} className="tag"><Term kind="condition" name={lb.cond}>{lb.text}</Term>{lb.from && <small className="faint"> · {t ? <Term {...t}>{lb.from}</Term> : lb.from}</small>}{x}</span>;
        return <span key={e.id} className="tag">{t ? <Term {...t}>{e.name}</Term> : e.name}{x}</span>;
      })}
    </div>
  );

  // 玩家看怪物：只有外表
  if (combat.isSecret(id)) {
    return (
      <div className="hotbar">
        <div className="hot-status">
          <div className="hot-name serif">{c.name}<small>{v.size} {v.type}</small></div>
          <div className="hot-wound">{c.live.dead ? '已经死亡' : woundOf(c.live.hp, v.hpMax)}</div>
          {effTags}
        </div>
        <div className="hot-actions muted small" style={{ alignSelf: 'center' }}>具体数值只有 DM 看得到。</div>
        <div className="hot-end">{turnButton}{fold}</div>
      </div>
    );
  }

  const econ = c.economy;
  const resList = Object.entries(v.resources).filter(([k, n]) => n > 0 && !hiddenRes.includes(k) && !k.startsWith('物品:'));
  const slots = Object.entries(v.slots).filter(([, n]) => n > 0);
  const pct = v.hpMax ? Math.max(0, Math.min(100, (c.live.hp / v.hpMax) * 100)) : 0;

  const at = castAt?.id === id ? castAt.L : null;
  /** 选了环阶时，这个法术能不能用这一环放 */
  const fits = (it: ActItem) => !it.slot || at == null || (it.slot.min <= at && at <= (it.slot.max ?? 9));
  const click = (e: Entry) => {
    const it = e.it;
    if (it.passive || !mine || !fits(it)) return;
    // 默认按最低的可用环；选了环阶就按那一环（放完回到默认）
    runAction(s, ui, id, it, it.slot && at != null ? at : undefined, e.r);
    if (it.slot && at != null) setCastAt(null);
  };

  // 所有按钮：每个动作一个；战斗中武器再以「借机攻击」（花反应）出现一次
  const entries: Entry[] = items.flatMap((it) => [
    { it, r: false, key: it.ref },
    ...(inCombat && it.group === '武器攻击' ? [{ it, r: true, key: `${it.ref}#r` }] : []),
  ]);
  const byKey = new Map(entries.map((e) => [e.key, e]));
  const quick = pins.map((k) => byKey.get(k)).filter((e): e is Entry => !!e);
  fireQuick.current = (n) => {
    const e = quick[n];
    if (!e || !mine || ui.aim || manage || quickRoll) return false;
    click(e);
    return true;
  };
  /** 这一下现在能不能做：用反应打的看反应，别的看 actionsFor 算好的 */
  const okOf = (e: Entry) => (e.r ? !c.live.dead && (!inCombat || econ.reaction > 0) : e.it.ok);
  const colUsed: Record<Col, boolean> = {
    action: inCombat && econ.action <= 0 && econ.attacksLeft <= 0,
    bonus: inCombat && econ.bonus <= 0,
    other: false,
  };
  const actBtn = (e: Entry, n?: number) => {
    const it = e.it;
    const avail = it.slot ? freeSlots(s, id, it.slot.min, it.slot.max) : [];
    const ok = fits(it);
    // 额外攻击打到一半：武器按钮高亮「再打一次」
    const again = inCombat && !e.r && it.group === '武器攻击' && econ.attacksLeft > 0;
    const pinned = pins.includes(e.key);
    const hint = n == null ? `右键：${pinned ? '从快捷栏拿掉' : '放进快捷栏'}` : `数字键 ${n + 1} · 右键：从快捷栏拿掉`;
    return (
      <span key={e.key} className="hot-act-wrap">
        <button
          className={'hot-act' + (okOf(e) ? '' : ' no') + (it.passive ? ' passive' : '') + (ok ? '' : ' off') + (again ? ' again' : '')}
          onClick={() => click(e)} disabled={(!mine && !it.passive) || !ok}
          onContextMenu={(ev) => { if (it.passive) return; ev.preventDefault(); togglePin(who, e.key); }}
          title={(it.term ? '' : [it.sub, it.why].filter(Boolean).join('\n') + '\n') + hint}
        >
          {n != null && <i className="hot-key">{n + 1}</i>}
          <CostIcon kind={costKind(it, e.r)} />
          {it.term ? <Term {...it.term} inButton>{it.name}</Term> : it.name}
          {e.r && <small>借机</small>}
          {again && <small>再打 · 剩 {econ.attacksLeft}</small>}
          {it.slot && <small>{at != null && ok ? `${at}环` : avail.length ? `${avail[0]}环` : '无位'}</small>}
          {it.group === '物品' && <small>×{(v.resources['物品:' + it.name] ?? 0) - (c.live.resourcesUsed['物品:' + it.name] ?? 0)}</small>}
        </button>
      </span>
    );
  };
  const inCol = (k: Col) => entries.filter((e) => colOf(e) === k);
  const actionCol = inCol('action');
  const mainActs = actionCol.filter((e) => !isGeneral(e.it));
  const general = actionCol.filter((e) => isGeneral(e.it));
  const otherCol = inCol('other');
  const otherActs = otherCol.filter((e) => !e.it.passive);
  const timed = otherCol.filter((e) => e.it.passive);
  const econState = (k: 'action' | 'bonus' | 'reaction') => !inCombat ? '' : k === 'action' && econ.attacksLeft > 0
    ? `攻击还剩 ${econ.attacksLeft} 次` : econ[k] > 0 ? (econ[k] > 1 ? `可用 ×${econ[k]}` : '可用') : '已用';
  const targets = ui.targets.filter((t) => s.state.combatants[t]);

  const parsedDc = rollDc.trim() !== '' && Number.isFinite(Number(rollDc)) ? Number(rollDc) : undefined;
  const isPc = c.kind === 'pc';
  const activeRollTab = isPc ? rollTab : 'abil';

  return (
    <div className="hotbar">
      <div className="hot-status">
        {showName && <div className="hot-name serif">{c.name}<small>{c.summoner ? `召唤自 ${name(c.summoner)}` : c.kind === 'pc' ? '角色' : c.kind === 'npc' ? 'NPC' : '怪物'}</small></div>}
        <div className="hot-vitals">
          <div className="hot-hp">
            <b className="hot-big">{c.live.hp}<small>/{v.hpMax}</small></b>
            {c.live.tempHp ? <span className="hot-tmp">+{c.live.tempHp}</span> : null}
            <div className={'hpbar' + (pct <= 50 ? ' low' : '')}><i style={{ width: `${pct}%` }} /></div>
          </div>
          <div className="hot-stat"><span>AC</span><b>{v.ac}</b></div>
          <div className="hot-stat"><span>{inCombat ? '移动' : '速度'}</span><b>{inCombat ? econ.move : v.speed}<small>尺</small></b></div>
        </div>
        {inCombat && (
          <div className="hot-econ">
            {/* 点一下在「可用 / 已用」之间切换（裁定、规则没覆盖到的额外动作），记进日志 */}
            {(['action', 'bonus', 'reaction'] as const).map((k) => (
              <button key={k} className={econ[k] ? 'on' : ''} disabled={!mine}
                title={`${ECON_CN[k]}：${econ[k] ? `可用${econ[k] > 1 ? ` ×${econ[k]}` : ''}` : '已用'}。点一下手动改成${econ[k] ? '已用' : '可用'}`}
                onClick={() => combat.dispatch({ type: 'setEconomy', id, patch: { [k]: econ[k] ? 0 : 1 } })}>
                <CostIcon kind={k} />{ECON_CN[k]}{econ[k] > 1 ? `×${econ[k]}` : ''}
              </button>
            ))}
            {econ.attacksLeft > 0 && <span className="on">攻击 ×{econ.attacksLeft}</span>}
          </div>
        )}
        {slots.length > 0 && (
          <div className="hot-slots">
            {slots.map(([L, n]) => {
              const left = n - (c.live.slotsUsed[Number(L)] ?? 0);
              const on = at === Number(L);
              return (
                <button
                  key={L} className={'slot-pick' + (on ? ' on' : '')} disabled={!left || !mine}
                  title={on ? '取消：回到默认（最低环）' : `${L} 环法术位：剩 ${left} / ${n}。点一下，下一个法术按 ${L} 环放`}
                  onClick={() => setCastAt(on ? null : { id, L: Number(L) })}
                >
                  <i>{L}</i>{Array.from({ length: n }, (_, k) => <b key={k} className={k < left ? 'on' : ''} />)}
                </button>
              );
            })}
          </div>
        )}
        {resList.length > 0 && (
          <div className="hot-res">
            {resList.map(([k, n]) => {
              const used = c.live.resourcesUsed[k] ?? 0;
              const set = (u: number) => combat.dispatch({ type: 'setUsage', id, resource: k, used: Math.max(0, Math.min(n, u)) });
              const tr = termOfResource({ key: k, name: (v.resourceNames ?? {})[k] ?? k });
              const label = (v.resourceNames ?? {})[k] ?? k;
              return (
                <span key={k} className={'hot-res-item' + (used >= n ? ' empty' : '')}>
                  {tr ? <Term {...tr} inButton><Clip text={label} /></Term> : <Clip text={label} />}
                  <b className="num">{n - used}<small>/{n}</small></b>
                  {mine && <>
                    <button className="tag-x" disabled={used >= n} onClick={() => set(used + 1)} title="用掉 1">−</button>
                    <button className="tag-x" disabled={used <= 0} onClick={() => set(used - 1)} title="恢复 1">+</button>
                  </>}
                  <button className="tag-x" onClick={() => setResHidden(id, k, true)} title="从动作栏拿掉（「详情」的资源表里可以加回来）">✕</button>
                </span>
              );
            })}
          </div>
        )}
        {c.live.hp === 0 && !c.live.dead && c.kind === 'pc' && <div className="dangerline">死亡豁免 {c.live.deathSaves.s}✓ {c.live.deathSaves.f}✗</div>}
        {effTags}
      </div>

      {ui.aim ? <div className="hot-actions"><AimBar ui={ui} name={name} /></div> : manage ? (
        <div className="hot-actions">
          <div className="hot-tabs">
            <button className="on">资源 / 时机能力</button>
            <span style={{ flex: 1 }} />
            <button className="btn ghost sm" onClick={() => setManage(false)} style={{ marginBottom: 2 }}>返回动作</button>
          </div>
          <ManagePanel s={s} engine={engine} id={id} mine={mine} />
        </div>
      ) : quickRoll ? (
        <div className="hot-actions">
          <div className="hot-tabs">
            <button className={activeRollTab === 'abil' ? 'on' : ''} onClick={() => setRollTab('abil')}>六围检定 / 豁免</button>
            {isPc && <button className={activeRollTab === 'skill' ? 'on' : ''} onClick={() => setRollTab('skill')}>技能检定<small>{SKILLS.length}</small></button>}
            <span style={{ flex: 1 }} />
            <label className="row tiny faint" style={{ gap: 4, marginRight: 6 }}>
              DC
              <input
                type="number" min={1} max={40} value={rollDc} placeholder="可选"
                onChange={(e) => setRollDc(e.target.value)}
                style={{ width: 52, height: 22, padding: '0 4px' }}
              />
            </label>
            <button className="btn ghost sm" onClick={() => setQuickRoll(false)} style={{ marginBottom: 2 }}>返回动作</button>
          </div>
          {activeRollTab === 'abil' ? (
            <div className="hot-grid hot-roll-panel">
              <div className="hot-roll-row">
                <span className="hot-roll-lbl">检定</span>
                {ABILS.map((a) => (
                  <button
                    key={'chk-' + a} className="hot-act" disabled={!mine}
                    onClick={() => combat.dispatch({ type: 'roll', roller: id, kind: 'check', ability: a, dc: parsedDc })}
                    title={`${ABIL_CN[a]}检定（${sgn(v.mod[a])}）`}
                  >
                    <span>{ABIL_CN[a]}</span>
                    <small>{sgn(v.mod[a])}</small>
                  </button>
                ))}
              </div>
              <div className="hot-roll-row">
                <span className="hot-roll-lbl">豁免</span>
                {ABILS.map((a) => {
                  const prof = v.save[a] !== v.mod[a];
                  return (
                    <button
                      key={'sav-' + a} className={'hot-act' + (prof ? ' open' : '')} disabled={!mine}
                      onClick={() => combat.dispatch({ type: 'roll', roller: id, kind: 'save', ability: a, dc: parsedDc })}
                      title={`${ABIL_CN[a]}豁免（${sgn(v.save[a])}）`}
                    >
                      <span>{ABIL_CN[a]}豁免</span>
                      <small>{sgn(v.save[a])}</small>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="hot-grid">
              {SKILLS.map(([en, cn, ab]) => {
                const b = skillBonus(v, cn, ab);
                const prof = b !== v.mod[ab];
                return (
                  <button
                    key={en} className={'hot-act' + (prof ? ' open' : '')} disabled={!mine}
                    onClick={() => combat.dispatch({ type: 'roll', roller: id, kind: 'check', ability: ab, skill: cn, dc: parsedDc })}
                    title={`${cn}（${ABIL_CN[ab]}）检定：${sgn(b)}`}
                  >
                    <span>{cn}</span>
                    <span className="faint tiny">{ABIL_CN[ab].slice(0, 1)}</span>
                    <small>{sgn(b)}</small>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : <div className="hot-actions">
        {/* 快捷栏的头：开关、当前目标、升环提示 */}
        <div className="hot-quick-head">
          <button className="hot-quick-tog" onClick={() => setQuickOpen(!quickOpen)} title={quickOpen ? '收起快捷栏' : '展开快捷栏'}>
            {quickOpen ? '▾' : '▸'} 快捷栏{quick.length > 0 && <small>{quick.length}</small>}
          </button>
          <span className="hot-targets">
            {targets.length
              ? <>目标 {targets.map((t) => (
                <button key={t} className="tag" onClick={() => combat.toggleTarget(t)} title="不再以它为目标">
                  {combat.isHidden(t) ? '看不见的东西' : name(t)} ✕
                </button>
              ))}</>
              : <span className="faint">没选目标：点攻击、法术时再在地图上点</span>}
          </span>
          <span style={{ flex: 1 }} />
          {at != null && <span className="tiny cast-at">按 {at} 环放 <button className="tag-x" onClick={() => setCastAt(null)} title="回到默认（最低环）">✕</button></span>}
        </div>
        {quickOpen && (
          <div className="hot-quick">
            {quick.length
              ? quick.slice(0, 9).map((e, n) => actBtn(e, n))
              : <span className="faint small">在下面任何一个按钮上点右键，就钉到这里；数字键 1～9 直接用。</span>}
          </div>
        )}
        <div className="hot-cols">
          <div className={'hot-col' + (colUsed.action ? ' used' : '')}>
            <h4><CostIcon kind="action" />动作<span>{econState('action')}</span></h4>
            <div className="hot-col-list">
              {mainActs.map((e) => actBtn(e))}
              {!mainActs.length && <span className="faint small">没有要花动作的攻击、法术或特性。</span>}
            </div>
            {general.length > 0 && (
              <details className="hot-more">
                <summary>通用动作（{general.map((e) => e.it.name).slice(0, 3).join('、')}…）</summary>
                <div className="hot-col-list">{general.map((e) => actBtn(e))}</div>
              </details>
            )}
          </div>
          <div className={'hot-col' + (colUsed.bonus ? ' used' : '')}>
            <h4><CostIcon kind="bonus" />附赠<span>{econState('bonus')}</span></h4>
            <div className="hot-col-list">
              {inCol('bonus').map((e) => actBtn(e))}
              {!inCol('bonus').length && <span className="faint small">没有附赠动作。</span>}
            </div>
          </div>
          <div className="hot-col">
            <h4><CostIcon kind="reaction" />反应 · 其他<span title="反应、免费动作、要花好几轮的">{inCombat ? `反应${econ.reaction > 0 ? '可用' : '已用'}` : ''}</span></h4>
            <div className="hot-col-list">
              {otherActs.map((e) => actBtn(e))}
              {!otherActs.length && <span className="faint small">没有。</span>}
            </div>
            {timed.length > 0 && (
              <details className="hot-more">
                <summary>时机到了会问（{timed.length}）</summary>
                <div className="hot-col-list">{timed.map((e) => actBtn(e))}</div>
              </details>
            )}
          </div>
        </div>
      </div>}

      <div className="hot-end">
        {turnButton}
        <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
          <button className={'btn sm' + (quickRoll ? ' on' : '')} style={{ flex: 1 }} disabled={!mine} onClick={() => setQuickRoll(!quickRoll)} title={isPc ? '快速选择六围检定、豁免或技能检定' : '快速选择六围检定或豁免'}>掷骰</button>
          <button className={'btn sm' + (manage ? ' on' : '')} style={{ flex: 1 }} onClick={() => setManage(!manage)} title="生命骰、法术位、次数；时机能力要不要问">资源</button>
          <button className="btn sm" style={{ flex: 1 }} onClick={onDetail} title="效应、手动调整、资源明细、检定">详情</button>
        </div>
        {fold}
      </div>
    </div>
  );
}

