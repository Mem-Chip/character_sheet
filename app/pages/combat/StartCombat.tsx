/**
 * 开始战斗：勾选进战斗的人（默认全勾）。没勾的留在场景里、战斗外 —— 不轮回合、随便行动；
 * 之后和战斗里的人动手会自动加入，DM 也可以在右键菜单里拉进来 / 移出去。
 */
import { useState } from 'react';
import { isObject, type Session } from '../../../src/combat';
import { Dialog } from '../../components/ui';
import { combat } from '../../lib/combat';

const SIDE_RANK: Record<string, number> = { party: 0, enemy: 1 };
const SIDE_CN: Record<string, string> = { party: '友', enemy: '敌' };

export function StartCombatDialog({ s, onClose }: { s: Session; onClose: () => void }) {
  const st = s.state;
  // 物件不进先攻；召唤物跟着主人走（不单独列）；死了的怪物（上一场留下的尸体）不列
  const ids = Object.keys(st.combatants)
    .filter((id) => { const c = st.combatants[id]; return !isObject(c) && !(c.summoner && st.combatants[c.summoner]) && !(c.live.dead && c.kind !== 'pc'); })
    .sort((a, b) => (SIDE_RANK[st.combatants[a].side] ?? 2) - (SIDE_RANK[st.combatants[b].side] ?? 2));
  const [picked, setPicked] = useState<Set<string>>(() => new Set(ids));
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const start = () => {
    const all = ids.every((id) => picked.has(id));
    combat.dispatch(all ? { type: 'startCombat' } : { type: 'startCombat', ids: ids.filter((id) => picked.has(id)) });
    onClose();
  };
  return (
    <Dialog title="开始战斗" onClose={onClose} footer={<>
      <button className="btn ghost" onClick={() => setPicked(new Set(picked.size === ids.length ? [] : ids))}>{picked.size === ids.length ? '全不选' : '全选'}</button>
      <span style={{ flex: 1 }} />
      <button className="btn" onClick={onClose}>取消</button>
      <button className="btn primary" disabled={!picked.size} onClick={start}>开始战斗（{picked.size} 人）</button>
    </>}>
      <p className="small muted" style={{ marginTop: 0 }}>勾选的人掷先攻进入战斗。没勾的留在场景里，不轮回合、可以随便行动；和战斗里的人动手时自动加入。</p>
      <div className="start-list">
        {ids.map((id) => {
          const c = st.combatants[id];
          return (
            <label key={id} className="row" style={{ gap: 8, padding: '3px 0' }}>
              <input type="checkbox" checked={picked.has(id)} onChange={() => toggle(id)} />
              <span className={'faction ' + (c.side === 'party' ? 'party' : c.side === 'enemy' ? 'enemy' : '')}>{SIDE_CN[c.side] ?? '中'}</span>
              <span>{c.name}</span>
              {c.live.dead && <span className="tiny faint">（已死亡）</span>}
            </label>
          );
        })}
      </div>
    </Dialog>
  );
}
