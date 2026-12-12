/** 参与者列表：先攻顺序、生命值、状态；点一下选中，点「目标」切换目标 */
import { useState } from 'react';
import { tokenMenu } from './TokenMenu';
import type { Session } from '../../../src/combat';
import { Panel, Tag } from '../../components/ui';
import { Term } from '../../components/Term';
import { termOfEffect } from '../../lib/terms';
import { combat, type CombatUi } from '../../lib/combat';
import { woundOf } from './Initiative';
import { avatarOf, effectLabel, rosterOrder } from './shared';

export function Roster({ s, ui, onAddPc, onAddMonster }: { s: Session; ui: CombatUi; onAddPc: () => void; onAddMonster: () => void }) {
  const st = s.state;
  // 玩家看不到 DM 藏起来的
  const ids = rosterOrder(s).filter((id) => !combat.isHidden(id));
  const dmRemote = ui.remote?.role === 'dm';
  const current = st.round !== null ? st.order[st.turnIndex] : null;
  // 战斗中 DM 拖动改先攻顺序（这里按真实顺序排，直接插）；轮到的人不能拖
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const canDrag = (id: string) => st.round !== null && (!ui.remote || dmRemote) && id !== current && !s.pending;
  const drop = (target: string) => {
    const from = dragId;
    setDragId(null); setOverId(null);
    if (!from || from === target || !st.order.includes(target)) return;
    const fromAt = st.order.indexOf(from);
    const rest = st.order.filter((x) => x !== from);
    let to = rest.indexOf(target);
    if (fromAt >= 0 && fromAt < st.order.indexOf(target)) to += 1;
    combat.dispatch({ type: 'setOrder', order: [...rest.slice(0, to), from, ...rest.slice(to)] });
  };
  return (
    <Panel
      title="参与者"
      flush
      aside={<>
        <button className="btn sm" onClick={onAddPc}>+ 角色</button>
        <button className="btn sm" onClick={onAddMonster}>+ 怪物</button>
      </>}
    >
      {ids.length === 0 && <div className="empty">暂无参与者，可从人物卡添加角色或添加怪物。</div>}
      {ids.map((id) => {
        const c = st.combatants[id];
        const v = s.view(id);
        const max = v.hpMax;
        const pct = max ? Math.max(0, Math.min(100, (c.live.hp / max) * 100)) : 0;
        const effects = Object.values(st.effects).filter((e) => e.bearer === id);
        const down = c.live.hp === 0 && !c.live.dead;
        const isTarget = ui.targets.includes(id);
        const secret = combat.isSecret(id);
        const hiddenNow = dmRemote && ui.remote!.hidden.includes(id);
        const av = avatarOf(s, ui, id);
        const out = st.round !== null && !st.order.includes(id);
        return (
          <div
            key={id}
            className={['cbt', (id === ui.selected || (ui.manySel ?? []).includes(id)) && 'sel', id === current && 'turn', c.live.dead && 'dead', isTarget && 'is-tgt', hiddenNow && 'is-hidden',
              out && 'out', dragId === id && 'dragging', overId === id && dragId !== id && 'drop'].filter(Boolean).join(' ')}
            onClick={(ev) => combat.clickCombatant(id, ev.shiftKey)}
            onContextMenu={(e) => tokenMenu(e, id, ui)}
            draggable={canDrag(id)}
            onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; setDragId(id); }}
            onDragEnd={() => { setDragId(null); setOverId(null); }}
            onDragOver={(e) => { if (dragId && !out) { e.preventDefault(); if (overId !== id) setOverId(id); } }}
            onDragLeave={() => { if (overId === id) setOverId(null); }}
            onDrop={(e) => { e.preventDefault(); drop(id); }}
            title={out && c.base.type === '物件' ? '物件：能被攻击，不进先攻' : out ? '战斗外：不轮回合、可以随便行动；DM 右键「加入战斗」，和战斗里的人动手时自动加入' : canDrag(id) ? '拖动调整顺序' : undefined}
          >
            <span className="init">{out ? '外' : c.initiative ?? '—'}</span>
            <span className="nm">
              {av && <img className="cbt-av" src={av} alt="" />}
              {c.name}
              {c.summoner && <span className="tiny faint" style={{ marginLeft: 4 }}>（{st.combatants[c.summoner]?.name ?? c.summoner}）</span>}
              <span className={'faction ' + (c.side === 'party' ? 'party' : c.side === 'enemy' ? 'enemy' : '')}>{c.side === 'party' ? '友' : c.side === 'enemy' ? '敌' : c.side}</span>
            </span>
            {secret
              ? <span className="hp small muted">{c.live.dead ? '' : woundOf(c.live.hp, max)}</span>
              : (
                <span className="hp num">
                  {c.live.hp}<span className="faint">/{max}</span>{c.live.tempHp ? <span className="tmp"> +{c.live.tempHp}</span> : null}
                </span>
              )}
            <div className="side">
              {!secret && <div className={'hpbar' + (pct <= 35 ? ' low' : '')} style={{ flexBasis: '100%' }}><i style={{ width: `${pct}%` }} /></div>}
              {hiddenNow && <Tag tone="warn">对玩家隐藏</Tag>}
              {c.live.dead && <Tag tone="danger">死亡</Tag>}
              {down && <Tag tone="danger">{c.live.stable ? '稳定' : `濒死 ${c.live.deathSaves.s}✓ ${c.live.deathSaves.f}✗`}</Tag>}
              {effects.map((e) => {
                const t = termOfEffect(e);
                const lb = effectLabel(e.name);
                const txt = e.key === 'concentration' ? `专注·${e.name}` : e.form ? `${e.name}·${e.form.name}` : e.name;
                return (
                  <Tag key={e.id} tone={e.key === 'concentration' || e.form ? 'accent' : undefined} title={e.suppressed ? '被同名效应压制' : undefined}>
                    <span style={e.suppressed ? { opacity: 0.5 } : undefined}>
                      {lb.cond
                        ? <><Term kind="condition" name={lb.cond}>{lb.text}</Term>{lb.from && <small className="faint"> · {t ? <Term {...t}>{lb.from}</Term> : lb.from}</small>}</>
                        : t ? <Term {...t}>{txt}</Term> : txt}
                    </span>
                  </Tag>
                );
              })}
              <span style={{ flex: 1 }} />
              {dmRemote && (
                <button className="btn ghost sm" onClick={(ev) => { ev.stopPropagation(); combat.setHidden(id, !hiddenNow); }} title={hiddenNow ? '向玩家显示该单位' : '对玩家隐藏（在列表、地图及日志中均不可见）'}>
                  {hiddenNow ? '显示' : '隐藏'}
                </button>
              )}
              <button
                className={'btn sm tgtbtn' + (isTarget ? ' on' : '')}
                onClick={(ev) => { ev.stopPropagation(); combat.toggleTarget(id); }}
                title="设为或取消当前动作的目标"
              >{isTarget ? '已选为目标' : '目标'}</button>
              {dmRemote && (
                <button
                  className="btn ghost sm"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    if (!confirm(`移除「${s.state.combatants[id]?.name ?? id}」？将同步清除其先攻、状态及地图上的棋子。`)) return;
                    combat.dispatch({ type: 'removeCombatant', id });
                  }}
                  title="从本场遭遇中彻底移除（若仅需移出地图，请使用「移出地图」）"
                >移除</button>
              )}
            </div>
          </div>
        );
      })}
    </Panel>
  );
}



