/**
 * 地图布局底部的两块：
 * - 左下角的**人物框**（CharCard）：选中者的生命值、AC、移动、动作经济、法术位、资源、效应；
 *   「展开详情」把它变成贴左边、整个高度的大面板（完整的 Actor：动作、效应、手动调整、资源明细）。
 * - 中间的**行动栏**（Hotbar）：常驻的快捷栏（右键任何动作钉上去，数字键 1～9 直接用，同一条显示目标）+
 *   可收起的全部动作，按**花什么**分三列（动作 / 附赠 / 反应·其他），列宽可以拖；右边结束回合。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ABILS, ABIL_CN, SKILLS, type Json } from '../../../src/sheet';
import { skillBonus, type Session } from '../../../src/combat';
import { Term } from '../../components/Term';
import { termOfEffect, termOfResource } from '../../lib/terms';
import { combat, type CombatUi } from '../../lib/combat';
import { setResHidden, useHiddenRes } from '../../lib/hotres';
import { togglePin, useCastAt, usePins } from '../../lib/hotpin';
import { clamp, dragPointer, isNums, useStored } from '../../lib/layout';
import { pickIcon, useIconData } from '../../lib/icons';
import { useApp } from '../../lib/store';
import { useLibraryVersion } from '../../lib/library';
import { Clip, sgn } from '../../components/ui';
import type { Engine } from '../../lib/engine';
import { Actor, COST_CN, CostIcon, actionsFor, costKind, freeSlots, runAction, type ActItem, type Group } from './Actor';
import { woundOf } from './Initiative';
import { ManagePanel } from './Manage';
import { effectLabel } from './shared';
import type { Namer } from './shared';

const ECON_CN = { action: '动作', bonus: '附赠', reaction: '反应' } as const;

/** 图标下面的小字：「匕首之云：移动立方」→「移动立方」；冒号后面是数字的（「吐息武器：15 尺锥形」）留前面那段 */
const shortName = (n: string) => { const [a, b] = n.split('：'); return b && !/^\d/.test(b) ? b : a; };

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

/** 现在选中、能看的那个人（藏起来的不算） */
const selectedId = (s: Session, ui: CombatUi) => (ui.selected && s.state.combatants[ui.selected] && !combat.isHidden(ui.selected) ? ui.selected : null);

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
            ? `点击地图放置范围${a.area.self ? (a.area.area.shape === 'emanation' || a.area.area.shape === 'sphere' || a.area.area.shape === 'cylinder' ? '（以自身为中心）' : '（从自身出发，随指针转向）') : ''}，范围内的单位将自动选中；也可在先攻条手动增减`
            : `${a.repeat ? '允许重复选择同一目标 · ' : ''}点击棋子或先攻条添加目标，右键移除${a.max != null && a.max > 1 ? '（可少选）' : ''}`}
          {a.range != null && !a.area?.self ? ` · 射程 ${a.range} 尺` : ''}
        </span>
      </div>
      <div className="aim-picks">
        {[...counts].map(([id, n]) => (
          <button key={id} className="tag" onClick={() => combat.aimUnpick(id)} title="移除一个">{combat.isHidden(id) ? '未知目标' : name(id)}{n > 1 ? ` ×${n}` : ''} ✕</button>
        ))}
        {!a.picks.length && <span className="faint small">尚未选择目标。</span>}
        <span style={{ flex: 1 }} />
        <button className="btn sm" onClick={combat.aimCancel}>取消</button>
        <button className="btn primary" disabled={!a.picks.length && !a.placed} onClick={combat.aimConfirm}>确认{a.cmd.type === 'useAction' && a.cmd.slotLevel ? `（${a.cmd.slotLevel} 环）` : ''}</button>
      </div>
    </div>
  );
}

/* ───────── 人物框 ───────── */

export function CharCard({ s, ui, engine, name, open, onOpen }: {
  s: Session; ui: CombatUi; engine: Engine; name: Namer; open: boolean; onOpen: (open: boolean) => void;
}) {
  const id = selectedId(s, ui);
  const [castAt, setCastAt] = useCastAt();
  const hiddenRes = useHiddenRes(id ?? '');

  if (!id) return <div className="char-empty muted small">点击地图棋子或先攻条中的单位以查看详情。</div>;

  // 展开：完整的角色详情，贴左边整个高度
  if (open) {
    return (
      <>
        <div className="char-bar">
          <b className="serif">角色详情</b>
          <span style={{ flex: 1 }} />
          <button className="btn ghost sm" onClick={() => onOpen(false)} title="收起详情面板">收起详情</button>
        </div>
        <div className="char-body detail"><Actor s={s} ui={ui} engine={engine} name={name} /></div>
      </>
    );
  }

  const c = s.state.combatants[id];
  const v = s.view(id);
  const inCombat = s.state.round !== null;
  const effects = Object.values(s.state.effects).filter((e) => e.bearer === id);
  const mine = combat.canControl(id);
  const r = ui.remote;

  const effTags = effects.length > 0 && (
    <div className="hot-effects">
      {effects.map((e) => {
        const t = termOfEffect(e);
        if (e.key === 'concentration') {
          return (
            <span key={e.id} className="tag accent">
              {t ? <Term {...t}>专注·{e.name}</Term> : `专注·${e.name}`}
              {mine && <button className="tag-x" title="结束专注" onClick={() => combat.dispatch({ type: 'endConcentration', id })}>✕</button>}
            </span>
          );
        }
        if (e.form) {
          return (
            <span key={e.id} className="tag accent">
              {t ? <Term {...t}>{e.name}·{e.form.name}</Term> : `${e.name}·${e.form.name}`}
              {mine && <button className="tag-x" title="解除变形" onClick={() => combat.dispatch({ type: 'removeEffect', id: e.id })}>✕</button>}
            </span>
          );
        }
        // 「睡眠术：失能」显示成失能（悬停看状态原文），来源小字（悬停看来源法术原文）
        const lb = effectLabel(e.name);
        // DM 手动挂的（/mod、/cond）：点 ✕ 拿掉
        const x = (!r || r.role === 'dm') && (e.origin?.kind === 'manual' || e.origin?.kind === 'condition')
          ? <button className="tag-x" title="移除此效应" onClick={() => combat.dispatch({ type: 'removeEffect', id: e.id })}>✕</button> : null;
        if (lb.cond) return <span key={e.id} className="tag"><Term kind="condition" name={lb.cond}>{lb.text}</Term>{lb.from && <small className="faint"> · {t ? <Term {...t}>{lb.from}</Term> : lb.from}</small>}{x}</span>;
        return <span key={e.id} className="tag">{t ? <Term {...t}>{e.name}</Term> : e.name}{x}</span>;
      })}
    </div>
  );
  const kindText = c.summoner ? `召唤自 ${name(c.summoner)}` : c.kind === 'pc' ? '角色' : c.kind === 'npc' ? 'NPC' : '怪物';

  // 玩家看怪物：只有外表
  if (combat.isSecret(id)) {
    return (
      <div className="char-body">
        <div className="hot-name serif">{c.name}<small>{v.size} {v.type}</small></div>
        <div className="hot-wound">{c.live.dead ? '已死亡' : woundOf(c.live.hp, v.hpMax)}</div>
        {effTags}
        <span className="faint small">详细数值仅 DM 可见。</span>
      </div>
    );
  }

  const econ = c.economy;
  const resList = Object.entries(v.resources).filter(([k, n]) => n > 0 && !hiddenRes.includes(k) && !k.startsWith('物品:'));
  const slots = Object.entries(v.slots).filter(([, n]) => n > 0);
  const pct = v.hpMax ? Math.max(0, Math.min(100, (c.live.hp / v.hpMax) * 100)) : 0;
  const at = castAt?.id === id ? castAt.L : null;

  return (
    <>
      <div className="char-body">
        <div className="hot-name serif">{c.name}<small>{kindText}</small></div>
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
                title={`${ECON_CN[k]}：${econ[k] ? `可用${econ[k] > 1 ? ` ×${econ[k]}` : ''}` : '已用'}（点击切换状态）`}
                onClick={() => combat.dispatch({ type: 'setEconomy', id, patch: { [k]: econ[k] ? 0 : 1 } })}>
                <CostIcon kind={k} />{ECON_CN[k]}{econ[k] > 1 ? `×${econ[k]}` : ''}
              </button>
            ))}
            {econ.attacksLeft > 0 && <span className="on">攻击 ×{econ.attacksLeft}</span>}
            {econ.slotSpellCast && (
              <button disabled={!mine} title="本回合已消耗过法术位施法（免法术位法术不受限制）。点击可手动清除限制"
                onClick={() => combat.dispatch({ type: 'setEconomy', id, patch: { slotSpellCast: false } })}>
                已用法术位 ✕
              </button>
            )}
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
                  title={on ? '取消指定环阶（恢复默认最低环）' : `${L} 环法术位（剩余 ${left} / ${n}），点击以指定下次施法环阶`}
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
                    <button className="tag-x" disabled={used >= n} onClick={() => set(used + 1)} title="消耗 1">−</button>
                    <button className="tag-x" disabled={used <= 0} onClick={() => set(used - 1)} title="恢复 1">+</button>
                  </>}
                  <button className="tag-x" onClick={() => setResHidden(id, k, true)} title="从人物框隐藏（可在「详情」资源列表中恢复显示）">✕</button>
                </span>
              );
            })}
          </div>
        )}
        {c.live.hp === 0 && !c.live.dead && c.kind === 'pc' && <div className="dangerline">死亡豁免 {c.live.deathSaves.s}✓ {c.live.deathSaves.f}✗</div>}
        {effTags}
      </div>
      <button className="char-open" onClick={() => onOpen(true)} title="展开完整角色详情面板（含效应、手动调整与资源明细）">展开详情 ▸</button>
    </>
  );
}

/* ───────── 行动栏 ───────── */

export function Hotbar({ s, ui, engine, name, turnButton, collapsed, onToggle }: {
  s: Session; ui: CombatUi; engine: Engine; name: Namer; turnButton: React.ReactNode; collapsed: boolean; onToggle: () => void;
}) {
  const id = selectedId(s, ui);
  // 自制法术的记录来自资料库：库取回来 / 改了要重算
  const libV = useLibraryVersion();
  const spells: Json[] = useMemo(() => engine.env.store.spellsAny, [engine, ui.version, libV]);
  const secret = !!id && combat.isSecret(id);
  const inCombat = s.state.round !== null;
  const items = useMemo(
    () => (id && !secret ? actionsFor(s, engine.rules, spells, id) : []),
    [s, s.state, s.state.seq, engine.rules, spells, id, secret, ui.version],
  );
  // 按 items 与战斗状态缓存按钮列表与三列分组，避免拖拽列宽或切换子面板时重复构造
  const { byKey, mainActs, general, bonusCol, otherActs, timed } = useMemo(() => {
    const entries: Entry[] = items.flatMap((it) => [
      { it, r: false, key: it.ref },
      ...(inCombat && it.group === '武器攻击' ? [{ it, r: true, key: `${it.ref}#r` }] : []),
    ]);
    const byKey = new Map(entries.map((e) => [e.key, e]));
    const actionCol: Entry[] = [];
    const bonusCol: Entry[] = [];
    const otherActs: Entry[] = [];
    const timed: Entry[] = [];
    for (const e of entries) {
      const col = colOf(e);
      if (col === 'action') actionCol.push(e);
      else if (col === 'bonus') bonusCol.push(e);
      else if (e.it.passive) timed.push(e);
      else otherActs.push(e);
    }
    const mainActs = actionCol.filter((e) => !isGeneral(e.it));
    const general = actionCol.filter((e) => isGeneral(e.it));
    return { byKey, mainActs, general, bonusCol, otherActs, timed };
  }, [items, inCombat]);
  const [castAt, setCastAt] = useCastAt();
  // 快捷栏：按角色名存（换一场遭遇照样在）
  const who = id ? s.state.combatants[id]?.name ?? id : '';
  const pins = usePins(who);
  const icons = useIconData();
  const { hotLabels } = useApp();
  /** 三列的宽度比例（拖中间的竖线改） */
  const [fr, setFr] = useStored<number[]>('dnd2024-engine:hot-cols', [1.4, 1, 1.2], isNums(3));
  const colsRef = useRef<HTMLDivElement>(null);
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
  // 没选人 / 看的是别人的怪物时没有快捷栏：先清掉，免得按键触发上一个人的动作
  fireQuick.current = () => false;
  /** 快速掷骰面板：怪物可选 6 围检定/豁免，玩家额外可选 18 项技能检定 */
  const [quickRoll, setQuickRollState] = useState(false);
  /** 资源 / 触发面板（和快速掷骰互斥，占动作区） */
  const [manage, setManageState] = useState(false);
  // 收起时点掷骰 / 资源：先展开
  const setQuickRoll = (on: boolean) => { setQuickRollState(on); if (on) { setManageState(false); if (collapsed) onToggle(); } };
  const setManage = (on: boolean) => { setManageState(on); if (on) { setQuickRollState(false); if (collapsed) onToggle(); } };
  const [rollTab, setRollTab] = useState<'abil' | 'skill'>('abil');
  const [rollDc, setRollDc] = useState('');
  const [rollNote, setRollNote] = useState('');

  const fold = <button className="btn ghost sm hot-fold" onClick={onToggle} title={collapsed ? '展开全部动作' : '收起全部动作，仅保留快捷栏'}>{collapsed ? '全部动作 ▴' : '收起 ▾'}</button>;
  const c = id ? s.state.combatants[id] : null;
  const mine = !!id && combat.canControl(id);
  const isPc = c?.kind === 'pc';
  const end = (
    <div className="hot-end">
      {turnButton}
      <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
        <button className={'btn sm' + (quickRoll ? ' on' : '')} style={{ flex: 1 }} disabled={!mine || combat.isSecret(id)} onClick={() => setQuickRoll(!quickRoll)} title={isPc ? '快速进行属性检定、豁免检定或技能检定（可附带 DC 与说明）' : '快速进行属性检定或豁免检定'}>检定/豁免</button>
        <button className={'btn sm' + (manage ? ' on' : '')} style={{ flex: 1 }} disabled={!id || combat.isSecret(id)} onClick={() => setManage(!manage)} title="管理生命骰、法术位、资源次数及触发询问">资源</button>
      </div>
      {fold}
      {/* 图标的许可（CC BY 3.0）要求写出处 */}
      <a className="hot-credit" href="https://game-icons.net" target="_blank" rel="noreferrer" title="动作图标来自 game-icons.net（Lorc、Delapouite 等作者），按 CC BY 3.0 使用">图标 game-icons.net</a>
    </div>
  );

  if (!id || !c) return <div className={'hotbar' + (collapsed ? ' folded' : '')}><div className="hot-empty muted small">选择一个单位以查看可用动作。</div>{end}</div>;
  if (combat.isSecret(id)) return <div className={'hotbar' + (collapsed ? ' folded' : '')}><div className="hot-empty muted small">敌方或中立单位的动作列表仅 DM 可见。</div>{end}</div>;

  const v = s.view(id);
  const econ = c.economy;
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
  // 图标格：只画图标，名字、代价、状态放进悬停卡片（下面跟着规则原文）
  const actBtn = (e: Entry, n?: number) => {
    const it = e.it;
    const avail = it.slot ? freeSlots(s, id, it.slot.min, it.slot.max) : [];
    const ok = fits(it);
    // 额外攻击打到一半：武器格亮绿框，角上是还剩几次
    const again = inCombat && !e.r && it.group === '武器攻击' && econ.attacksLeft > 0;
    const pinned = pins.includes(e.key);
    const row = it.ref.startsWith('weapon:') ? v.attacks.find((x) => 'weapon:' + x.id === it.ref) : undefined;
    const ic = pickIcon(icons, { ref: it.ref, name: it.name, group: it.group, dmgType: row?.damageType });
    const body = ic.name ? icons?.icons[ic.name] : undefined;
    const left = it.group === '物品' ? (v.resources['物品:' + it.name] ?? 0) - (c.live.resourcesUsed['物品:' + it.name] ?? 0) : null;
    const lvl = it.slot ? (at != null && ok ? at : avail[0] ?? null) : null;
    const kc = costKind(it, e.r);
    const lead = [
      // 名字在悬停卡片的标题上，这里不重复
      e.r ? '借机攻击（消耗反应）' : '',
      [COST_CN[kc], it.sub].filter(Boolean).join(' · '),
      it.slot ? (lvl != null ? `以 ${lvl} 环施放` : '无可用法术位') : '',
      again ? `额外攻击（剩余 ${econ.attacksLeft} 次）` : '',
      it.held === false ? '未持握（攻击时自动拔出，不可用于借机攻击）' : '',
      left != null ? `剩余 ${left}` : '',
      !okOf(e) && it.why ? '✗ ' + it.why : '',
      it.passive ? '满足触发条件时自动询问，无法主动施放' : n == null ? `右键：${pinned ? '从快捷栏移除' : '固定到快捷栏'}` : `快捷键 ${n + 1} · 右键：从快捷栏移除`,
    ].filter(Boolean);
    return (
      <span key={e.key} className="hot-act-wrap">
        <button
          className={`hot-act tile t-${ic.tone}` + (hotLabels ? ' labeled' : '') + (okOf(e) ? '' : ' no') + (it.passive ? ' passive' : '') + (ok ? '' : ' off') + (again ? ' again' : '') + (it.held === false ? ' sheathed' : '')}
          onClick={() => click(e)} disabled={(!mine && !it.passive) || !ok}
          onContextMenu={(ev) => { if (it.passive) return; ev.preventDefault(); togglePin(who, e.key); }}
          aria-label={it.name} data-ref={it.ref} data-icon={ic.name ?? undefined}
        >
          <Term kind={it.term?.kind ?? 'none'} name={it.term?.name ?? it.name} source={it.term?.source} cls={it.term?.cls} level={it.term?.level} lead={lead} className="tile-in">
            {body
              ? <svg viewBox={`0 0 ${body[0]} ${body[0]}`} aria-hidden="true" dangerouslySetInnerHTML={{ __html: body[1] }} />
              : <span className="tile-txt">{it.name.slice(0, 2)}</span>}
          </Term>
          {/* 名字小字（设置里可关）：「匕首之云：移动立方」只写冒号后面那段，和法术本身分得开 */}
          {hotLabels && <span className="tile-label">{(e.r ? '借机 ' : '') + shortName(it.name)}</span>}
          {n != null && <i className="hot-key">{n + 1}</i>}
          {e.r && <i className="tile-r"><CostIcon kind="reaction" /></i>}
          {lvl != null && <i className="tile-n lv">{lvl}</i>}
          {again && <i className="tile-n">{econ.attacksLeft}</i>}
          {left != null && <i className="tile-n">{left}</i>}
          {it.slot && lvl == null && <i className="tile-n">✗</i>}
        </button>
      </span>
    );
  };
  const econState = (k: 'action' | 'bonus' | 'reaction') => !inCombat ? '' : k === 'action' && econ.attacksLeft > 0
    ? `攻击还剩 ${econ.attacksLeft} 次` : econ[k] > 0 ? (econ[k] > 1 ? `可用 ×${econ[k]}` : '可用') : '已用';
  const targets = ui.targets.filter((t) => s.state.combatants[t]);

  /** 拖第 i 条竖线：左右两列按鼠标挪的像素重新分比例（每列至少 90 像素） */
  const startSplit = (i: number, ev: React.PointerEvent) => {
    const cols = [...(colsRef.current?.querySelectorAll(':scope > .hot-col') ?? [])].map((x) => x.getBoundingClientRect().width);
    if (cols.length !== 3) return;
    const pair = cols[i] + cols[i + 1], tot = fr[i] + fr[i + 1];
    let cur = fr;
    dragPointer(ev, (dx) => {
      const a = clamp(cols[i] + dx, 90, pair - 90);
      cur = fr.slice();
      cur[i] = (a / pair) * tot;
      cur[i + 1] = tot - cur[i];
      setFr(cur, false);
    }, () => setFr(cur));
  };

  const parsedDc = rollDc.trim() !== '' && Number.isFinite(Number(rollDc)) ? Number(rollDc) : undefined;
  const noteText = rollNote.trim();
  const labelWithNote = (base: string) => (noteText ? `${base} · ${noteText}` : undefined);
  const activeRollTab = isPc ? rollTab : 'abil';

  // 快捷栏：一直在
  const quickBar = (
    <>
      <div className="hot-quick-head">
        <b className="hot-quick-tit">快捷栏</b>
        <span className="hot-targets">
          {targets.length
            ? <>目标 {targets.map((t) => (
              <button key={t} className="tag" onClick={() => combat.toggleTarget(t)} title="取消目标">
                {combat.isHidden(t) ? '未知目标' : name(t)} ✕
              </button>
            ))}</>
            : <span className="faint">未选择目标（使用攻击或法术时可在地图上选取）</span>}
        </span>
        <span style={{ flex: 1 }} />
        {at != null && <span className="tiny cast-at">以 {at} 环施放 <button className="tag-x" onClick={() => setCastAt(null)} title="恢复默认最低环阶">✕</button></span>}
      </div>
      <div className="hot-quick">
        {quick.length
          ? quick.slice(0, 9).map((e, n) => actBtn(e, n))
          : <span className="faint small">右键点击动作列表中的任意项目可固定至此，按数字键 1–9 快速触发。</span>}
      </div>
    </>
  );

  let body: React.ReactNode = null;
  if (ui.aim) body = <AimBar ui={ui} name={name} />;
  else if (manage) {
    body = <>
      <div className="hot-tabs">
        <button className="on">资源与触发</button>
        <span style={{ flex: 1 }} />
        <button className="btn ghost sm" onClick={() => setManage(false)} style={{ marginBottom: 2 }}>返回动作</button>
      </div>
      <ManagePanel s={s} engine={engine} id={id} mine={mine} />
    </>;
  } else if (quickRoll) {
    body = <>
      <div className="hot-tabs">
        <button className={activeRollTab === 'abil' ? 'on' : ''} onClick={() => setRollTab('abil')}>六围检定 / 豁免</button>
        {isPc && <button className={activeRollTab === 'skill' ? 'on' : ''} onClick={() => setRollTab('skill')}>技能检定<small>{SKILLS.length}</small></button>}
        <span style={{ flex: 1 }} />
        <label className="row tiny faint" style={{ gap: 4, marginRight: 6 }}>
          说明
          <input
            type="text" value={rollNote} placeholder="可选（如：听门后）"
            onChange={(e) => setRollNote(e.target.value)}
            style={{ width: 118, height: 22, padding: '0 6px' }}
          />
        </label>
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
            <span className="hot-roll-lbl">属性检定</span>
            {ABILS.map((a) => (
              <button
                key={'chk-' + a} className="hot-act" disabled={!mine}
                onClick={() => combat.dispatch({ type: 'roll', roller: id, kind: 'check', ability: a, dc: parsedDc, label: labelWithNote(`${ABIL_CN[a]}检定`) })}
                title={`${ABIL_CN[a]}检定（${sgn(v.mod[a])}）`}
              >
                <span>{ABIL_CN[a]}检定</span>
                <small>{sgn(v.mod[a])}</small>
              </button>
            ))}
          </div>
          <div className="hot-roll-row">
            <span className="hot-roll-lbl">豁免检定</span>
            {ABILS.map((a) => {
              const prof = v.save[a] !== v.mod[a];
              return (
                <button
                  key={'sav-' + a} className={'hot-act' + (prof ? ' open' : '')} disabled={!mine}
                  onClick={() => combat.dispatch({ type: 'roll', roller: id, kind: 'save', ability: a, dc: parsedDc, label: labelWithNote(`${ABIL_CN[a]}豁免`) })}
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
                onClick={() => combat.dispatch({ type: 'roll', roller: id, kind: 'check', ability: ab, skill: cn, dc: parsedDc, label: labelWithNote(`${ABIL_CN[ab]}（${cn}）检定`) })}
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
    </>;
  } else if (!collapsed) {
    body = (
      <div className="hot-cols" ref={colsRef} style={{ gridTemplateColumns: `minmax(0, ${fr[0]}fr) 7px minmax(0, ${fr[1]}fr) 7px minmax(0, ${fr[2]}fr)` }}>
        <div className={'hot-col' + (colUsed.action ? ' used' : '')}>
          <h4><CostIcon kind="action" />动作<span>{econState('action')}</span></h4>
          <div className="hot-col-list">
            {mainActs.map((e) => actBtn(e))}
            {!mainActs.length && <span className="faint small">暂无消耗动作的攻击、法术或特性。</span>}
          </div>
          {general.length > 0 && (
            <details className="hot-more">
              <summary>通用动作（{general.map((e) => e.it.name).slice(0, 3).join('、')}…）</summary>
              <div className="hot-col-list">{general.map((e) => actBtn(e))}</div>
            </details>
          )}
        </div>
        <div className="hot-split" onPointerDown={(e) => startSplit(0, e)} title="拖动调整两列的宽度" />
        <div className={'hot-col' + (colUsed.bonus ? ' used' : '')}>
          <h4><CostIcon kind="bonus" />附赠<span>{econState('bonus')}</span></h4>
          <div className="hot-col-list">
            {bonusCol.map((e) => actBtn(e))}
            {!bonusCol.length && <span className="faint small">暂无附赠动作。</span>}
          </div>
        </div>
        <div className="hot-split" onPointerDown={(e) => startSplit(1, e)} title="拖动调整两列的宽度" />
        <div className="hot-col">
          <h4><CostIcon kind="reaction" />反应 · 其他<span title="包含反应、免费动作及长耗时动作">{inCombat ? `反应${econ.reaction > 0 ? '可用' : '已用'}` : ''}</span></h4>
          <div className="hot-col-list">
            {otherActs.map((e) => actBtn(e))}
            {!otherActs.length && <span className="faint small">暂无。</span>}
          </div>
          {timed.length > 0 && (
            <details className="hot-more">
              <summary>时机触发（{timed.length}）</summary>
              <div className="hot-col-list">{timed.map((e) => actBtn(e))}</div>
            </details>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={'hotbar' + (collapsed && !body ? ' folded' : '')}>
      <div className="hot-actions">
        {quickBar}
        {body && <div className="hot-body">{body}</div>}
      </div>
      {end}
    </div>
  );
}
