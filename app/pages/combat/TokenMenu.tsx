/**
 * 右键菜单（地图棋子、先攻条、参与者列表都用这个）：设为目标、选中、状态（DM）、拿下地图、藏起 / 亮出（DM）。
 * 选目标模式里右键不开菜单，还是「去掉一个」。
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isObject, type Session } from '../../../src/combat';
import { combat, type CombatUi } from '../../lib/combat';
import type { Engine } from '../../lib/engine';
import { getApp, actions } from '../../lib/store';
import { termOfEffect, termOfKey } from '../../lib/terms';
import { Term } from '../../components/Term';
import { NumInput } from '../../components/ui';
import { CREATURE_SIZES, LIGHT_PRESETS, avatarOf, cropAvatarFile, effectLabel, type Namer } from './shared';
import { isConditionKey, nameOfKey } from '../../../src/keys';

let open: { id: string; x: number; y: number } | null = null;
const subs = new Set<() => void>();
const emit = () => { for (const f of subs) f(); };

/** 在 (x, y) 给参与者 id 开菜单；选目标模式里改成去掉一个 */
export function tokenMenu(e: React.MouseEvent, id: string, ui: CombatUi): void {
  e.preventDefault();
  e.stopPropagation();
  if (ui.aim) { combat.aimUnpick(id); return; }
  open = { id, x: e.clientX, y: e.clientY };
  emit();
}
const close = () => { if (open) { open = null; emit(); } };

export function TokenMenu({ s, ui, engine, name }: { s: Session; ui: CombatUi; engine: Engine; name: Namer }) {
  const m = useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => open);
  const el = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [conds, setConds] = useState(false);

  useEffect(() => {
    if (!m) return;
    setConds(false);
    const down = (e: MouseEvent) => { if (!el.current?.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', down, true); window.removeEventListener('keydown', key); };
  }, [m]);
  // 放在鼠标处；超出屏幕就往回收
  useLayoutEffect(() => {
    if (!m || !el.current) return;
    const b = el.current.getBoundingClientRect();
    setPos({ x: Math.min(m.x, window.innerWidth - b.width - 8), y: Math.min(m.y, window.innerHeight - b.height - 8) });
  }, [m, conds]);

  if (!m) return null;
  const c = s.state.combatants[m.id];
  if (!c) return null;
  const r = ui.remote;
  const dm = !r || r.role === 'dm';
  const onMap = !!r?.map.tokens[m.id];
  const z = r?.map.tokens[m.id]?.z ?? 0;
  const mine = combat.canControl(m.id);
  const effects = Object.values(s.state.effects).filter((e) => e.bearer === m.id);
  const conditions = engine.rules.keys().filter(isConditionKey);
  // 身上已有的状态：手动加的按模板认，法术 / 特性带来的按名字认
  const label = nameOfKey;
  const has = (k: string) => effects.find((e) => e.origin?.ref === k || effectLabel(e.name).cond === label(k));
  const isCond = (e: (typeof effects)[number]) => conditions.some((k) => e.origin?.ref === k || effectLabel(e.name).cond === label(k));
  const act = (f: () => void) => () => { f(); close(); };

  const curAvatar = avatarOf(s, ui, m.id);
  const ctl = c.controller;
  const curOwner = r ? r.owners[ctl] : undefined;
  const linkedCardId = ui.links[m.id];
  const linkedCard = linkedCardId ? getApp().cards[linkedCardId] : undefined;

  return (
    <div ref={el} className="panel menu-pop ctx-menu" style={{ left: pos?.x ?? m.x, top: pos?.y ?? m.y, visibility: pos ? 'visible' : 'hidden' }} onContextMenu={(e) => e.preventDefault()}>
      <div className="menu-head">
        <b className="serif">{name(m.id)}</b>
        {effects.length > 0 && (
          <div className="ctx-effs">
            {effects.map((e) => {
              const t = termOfEffect(e);
              const lb = effectLabel(e.name);
              const txt = e.key === 'concentration' ? `专注·${e.name}` : e.form ? `${e.name}·${e.form.name}` : e.name;
              return (
                <span key={e.id} className={'tag' + (e.key === 'concentration' || e.form ? ' accent' : '')}>
                  {lb.cond
                    ? <><Term kind="condition" name={lb.cond}>{lb.text}</Term>{lb.from && <small className="faint"> · {t ? <Term {...t}>{lb.from}</Term> : lb.from}</small>}</>
                    : t ? <Term {...t}>{txt}</Term> : txt}
                </span>
              );
            })}
          </div>
        )}
      </div>
      <button onClick={act(() => combat.select(m.id))}>选中</button>
      <button onClick={act(() => combat.toggleTarget(m.id))}>{ui.targets.includes(m.id) ? '取消目标' : '设为目标'}</button>
      {(dm || mine) && (
        <>
          <button onClick={() => fileRef.current?.click()}>{curAvatar ? '更换立绘…' : '上传立绘…'}</button>
          <input
            ref={fileRef} type="file" accept="image/*" hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              const targetId = m.id;
              close();
              try {
                const dataUrl = await cropAvatarFile(f);
                combat.setAvatar(targetId, dataUrl);
              } catch { combat.toast('无法读取该图片'); }
            }}
          />
          {curAvatar && <button onClick={act(() => combat.setAvatar(m.id, null))}>清除立绘</button>}
        </>
      )}
      {r && dm && c.kind === 'pc' && curOwner != null && (
        <button onClick={act(() => {
          combat.setOwner(ctl, null);
          if (linkedCardId && getApp().cards[linkedCardId]) actions.update(linkedCardId, (ch) => { ch.dmControlled = true; });
        })} title="将该角色设为由 DM 常驻接管，无需每次手动代答">设为 DM 接管</button>
      )}
      {r && dm && c.kind === 'pc' && curOwner == null && linkedCard?.owner && linkedCard.owner.id !== r.me && (
        <button onClick={act(() => {
          combat.setOwner(ctl, linkedCard.owner!.id);
          actions.update(linkedCardId!, (ch) => { ch.dmControlled = false; });
        })}>交还 {linkedCard.owner.name} 操控</button>
      )}
      {dm && <button onClick={() => setConds(!conds)}>状态{effects.length ? `（${effects.length}）` : ''} {conds ? '▴' : '▾'}</button>}
      {dm && conds && (
        <div className="ctx-conds">
          {effects.filter((e) => !isCond(e)).map((e) => {
            const t = termOfEffect(e);
            const txt = e.key === 'concentration' ? `专注·${e.name}` : e.name;
            return (
              <button key={e.id} className="on" title="移除" onClick={() => combat.dispatch(e.key === 'concentration' ? { type: 'endConcentration', id: m.id } : { type: 'removeEffect', id: e.id })}>
                {t ? <Term {...t} inButton>{txt}</Term> : txt} ✕
              </button>
            );
          })}
          {conditions.map((k) => {
            const e = has(k);
            const t = termOfKey(k);
            return (
              <button key={k} className={e ? 'on' : ''} onClick={() => combat.dispatch(e ? { type: 'removeEffect', id: e.id } : { type: 'applyEffect', to: m.id, template: k })}>
                {t ? <Term {...t} inButton>{label(k)}</Term> : label(k)}{e ? ' ✕' : ''}
              </button>
            );
          })}
        </div>
      )}
      {/* 离地高度：飞着、悬在空中、站在高处（只影响距离怎么量，不扣移动力）；选中棋子后 PageUp / PageDown 也能调 */}
      {r && onMap && (dm || mine) && (
        <div className="ctx-elev" title="离地高度（尺）：距离按立体算。选中棋子后按 PageUp / PageDown 每次调 5 尺">
          <span>离地高度</span>
          <button className="btn ghost sm" onClick={() => combat.setElevation(m.id, z - 5)} aria-label="降低 5 尺">−</button>
          <NumInput value={z} min={-500} max={5000} onChange={(n) => combat.setElevation(m.id, n)} />
          <button className="btn ghost sm" onClick={() => combat.setElevation(m.id, z + 5)} aria-label="升高 5 尺">+</button>
          <span className="faint">尺</span>
        </div>
      )}
      {/* DM 调整棋子体型（微型 1×1 ~ 超巨型 4×4） */}
      {dm && (
        <div className="ctx-elev" title="调整该单位的体型（决定地图上棋子所占格数，记入日志且可撤销）">
          <span>体型</span>
          <select value={c.base.size || '中型'} onChange={(e) => {
            combat.dispatch({ type: 'setSize', id: m.id, size: e.target.value });
            close();
          }}>
            {CREATURE_SIZES.map((sz) => <option key={sz} value={sz}>{sz}</option>)}
          </select>
        </div>
      )}
      {/* 带在身上的光源（火把、光亮术）：跟着棋子走，开着视线时照亮周围 */}
      {r && onMap && (dm || mine) && (() => {
        const cur = r.map.light?.sources?.['on:' + m.id];
        const pick = cur ? LIGHT_PRESETS.findIndex((p) => p.name === cur.name && p.bright === cur.bright && p.dim === cur.dim) : -1;
        return (
          <div className="ctx-elev" title="带在身上的光源：跟着棋子走。地图开着视线时，黑暗里靠它照亮">
            <span>光源</span>
            <select value={cur ? String(pick) : ''} onChange={(e) => {
              const p = e.target.value === '' ? null : LIGHT_PRESETS[Number(e.target.value)];
              const key = 'on:' + m.id;
              combat.patchMap((mp) => {
                const src = ((mp.light ??= {}).sources ??= {});
                if (p) src[key] = { on: m.id, bright: p.bright, dim: p.dim, name: p.name }; else delete src[key];
              });
              void combat.map({ action: 'light', on: m.id, bright: p?.bright ?? 0, dim: p?.dim ?? 0, name: p?.name ?? '' });
            }}>
              <option value="">无</option>
              {cur && pick < 0 && <option value="-1" disabled>{cur.name ?? '自定义'}</option>}
              {LIGHT_PRESETS.map((p, i) => <option key={p.name} value={i}>{p.name}</option>)}
            </select>
          </div>
        );
      })()}
      {r && onMap && (dm || mine) && (
        <button onClick={act(() => {
          const raw = window.prompt('请输入最大传送距离（尺），留空表示不限：', '30');
          if (raw === null) return;
          const n = Number(raw.trim());
          combat.startTeleport(m.id, raw.trim() && Number.isFinite(n) ? n : null);
        })}>传送…</button>
      )}
      {r && onMap && (dm || mine) && (
        <button onClick={act(() => {
          if (!confirm(`将「${name(m.id)}」移出地图？该单位仍保留在遭遇中，后续可重新放置。`)) return;
          combat.patchMap((mp) => { delete mp.tokens[m.id]; });
          void combat.map({ action: 'token', id: m.id, x: null });
        })}>移出地图</button>
      )}
      {/* 战斗中：移出战斗（留在场景里）/ 加入战斗（掷骰或填数）/ 改先攻重排。轮到的人只能移出（先把回合交出去） */}
      {dm && s.state.round !== null && (s.state.order[s.state.turnIndex] !== m.id || s.state.order.length > 1) && !isObject(c) && (() => {
        const now = s.state.order[s.state.turnIndex] === m.id;
        const inOrder = s.state.order.includes(m.id);
        const askValue = (title: string) => {
          const raw = window.prompt(title, c.initiative != null ? String(c.initiative) : '');
          if (raw === null || !raw.trim()) return;
          const v = Number(raw.trim());
          if (!Number.isFinite(v)) { combat.toast('请输入有效的先攻数值。'); return; }
          combat.dispatch({ type: 'joinInitiative', id: m.id, value: v });
        };
        return inOrder ? (
          <>
            {!now && <button onClick={act(() => askValue(`修改「${name(m.id)}」的先攻数值（将按新数值重新排序）：`))}>修改先攻…</button>}
            {s.state.order.length > 1 && (
              <button onClick={act(() => combat.dispatch({ type: 'leaveCombat', id: m.id }))} title="留在场景里，不再轮回合、不算动作经济">
                移出战斗{c.live.dead ? '（已死亡）' : now ? '（结束当前回合）' : ''}
              </button>
            )}
          </>
        ) : (
          <>
            <button onClick={act(() => combat.dispatch({ type: 'joinInitiative', id: m.id }))}>加入战斗（掷先攻）</button>
            <button onClick={act(() => askValue(`请输入「${name(m.id)}」的先攻数值：`))}>加入战斗（填先攻）…</button>
          </>
        );
      })()}
      {r && dm && <button onClick={act(() => combat.setHidden(m.id, !r.hidden.includes(m.id)))}>{r.hidden.includes(m.id) ? '向玩家显示' : '对玩家隐藏'}</button>}
      {/* 彻底从这场遭遇里删掉（不是「移出地图」：那个只是从地图上拿开，人还在先攻里） */}
      {dm && (
        <button
          className="danger"
          onClick={act(() => {
            if (!confirm(`从本场遭遇中移除「${name(m.id)}」？将同步清除其先攻、状态与地图上的棋子。`)) return;
            combat.dispatch({ type: 'removeCombatant', id: m.id });
          })}
        >从遭遇中移除</button>
      )}
    </div>
  );
}

