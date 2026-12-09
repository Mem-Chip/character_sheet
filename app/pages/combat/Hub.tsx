/**
 * 遭遇管理（战斗页没进任何遭遇时显示）：各战役的遭遇列表、进入、新开（可以沿用某一场的地图）、删除，
 * 最上面是「继续上次的遭遇」。本地遭遇（不联网、只存在这台电脑上）只留底下一个小入口。
 */
import { useEffect, useState } from 'react';
import { api, type Campaign } from '../../lib/api';
import { combat, lastEncounter } from '../../lib/combat';
import type { Engine } from '../../lib/engine';
import { actions } from '../../lib/store';
import { useSync } from '../../lib/sync';
import { Tag } from '../../components/ui';

interface EncRow { id: string; name: string; updated: number; closed?: number }

const when = (t: number) => {
  const d = Date.now() - t;
  if (d < 60_000) return '刚刚';
  if (d < 3600_000) return `${Math.floor(d / 60_000)} 分钟前`;
  if (d < 86400_000) return `${Math.floor(d / 3600_000)} 小时前`;
  return new Date(t).toLocaleDateString('zh-CN');
};

export function EncounterHub({ engine, onLocal }: { engine: Engine; onLocal: () => void }) {
  const sync = useSync();
  const [camps, setCamps] = useState<Campaign[] | null>(null);
  const [encs, setEncs] = useState<Record<string, EncRow[]>>({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const { campaigns } = await api<{ campaigns: Campaign[] }>('GET', 'campaigns');
      const lists = await Promise.all(campaigns.map((c) => api<{ encounters: EncRow[] }>('GET', `campaigns/${c.id}/encounters`)));
      setEncs(Object.fromEntries(campaigns.map((c, i) => [c.id, lists[i].encounters])));
      setCamps(campaigns);
    } catch (e) { setErr((e as Error).message); }
  };
  useEffect(() => { if (sync.user) void load(); }, [sync.user]);

  const enter = async (id: string) => {
    setBusy(true);
    try { await combat.join(engine, id); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  // 上次进的那场（还在列表里才显示）
  const lastId = lastEncounter();
  const last = camps && lastId ? camps.flatMap((c) => (encs[c.id] ?? []).map((e) => ({ e, c }))).find((x) => x.e.id === lastId) : null;

  return (
    <div className="page hub">
      <div className="combat-bar">
        <h2 className="serif">遭遇</h2>
        <span className="muted small">战役遭遇由服务器实时同步，所有成员均可加入并查看同一场战斗。</span>
        <span style={{ flex: 1 }} />
        {sync.user && <button className="btn ghost sm" onClick={() => void load()}>刷新</button>}
      </div>

      {!sync.user ? (
        <div className="panel hub-empty">
          <p>请先在右上角登录，登录后将显示你所在战役的遭遇列表。</p>
          <p className="muted small">登录后可前往「战役」页面创建新战役或通过邀请码加入。</p>
        </div>
      ) : camps === null ? <div className="empty">正在读取数据…</div>
        : !camps.length ? (
          <div className="panel hub-empty">
            <p>暂未加入任何战役。</p>
            <button className="btn primary" onClick={() => actions.go('campaigns')}>前往「战役」页面</button>
          </div>
        ) : (
          <div className="stack">
            {last && (
              <div className="panel hub-last">
                <div>
                  <div className="tiny faint">最近遭遇</div>
                  <b className="serif">{last.e.name}</b> <span className="muted small">· {last.c.name} · {when(last.e.updated)}</span>
                </div>
                <button className="btn primary" disabled={busy} onClick={() => void enter(last.e.id)}>继续</button>
              </div>
            )}
            <div className="hub-grid">
              {camps.map((c) => <CampaignCard key={c.id} c={c} list={encs[c.id] ?? []} busy={busy} onEnter={enter} onChanged={load} onErr={setErr} />)}
            </div>
          </div>
        )}

      {err && <div className="dangerline small">{err}</div>}

      <div className="hub-local small muted">
        仅需单机测试规则？<button className="btn ghost sm" onClick={onLocal}>打开本地遭遇</button>（数据仅保存在当前浏览器本地）
      </div>
    </div>
  );
}

function CampaignCard(p: { c: Campaign; list: EncRow[]; busy: boolean; onEnter: (id: string) => Promise<void>; onChanged: () => Promise<void>; onErr: (e: string) => void }) {
  const { c, list } = p;
  const dm = c.role === 'dm';
  const [name, setName] = useState('');
  // 新遭遇沿用哪一场的地图（底图、格子、画的东西；棋子不带）。默认沿用最近那场
  const [mapFrom, setMapFrom] = useState<string>(list[0]?.id ?? '');
  useEffect(() => { if (mapFrom && !list.some((e) => e.id === mapFrom)) setMapFrom(list[0]?.id ?? ''); }, [list]);

  const create = async () => {
    try {
      const r = await api<{ id: string }>('POST', `campaigns/${c.id}/encounters`, { name: name.trim() || '遭遇', ...(mapFrom ? { copyMapFrom: mapFrom } : {}) });
      setName('');
      await p.onEnter(r.id);
    } catch (e) { p.onErr((e as Error).message); }
  };
  const remove = (e: EncRow) => {
    const lost = e.closed ? '' : '\n\n该遭遇尚未归档，关联人物卡在本场中的生命值、资源、法术位及效应变化将不会写入原卡。如需保留进度，请先进入遭遇并点击「归档」。';
    if (!confirm(`删除遭遇「${e.name}」？此操作将同时删除战斗日志与地图数据。${lost}`)) return;
    api('DELETE', `encounters/${e.id}`).then(p.onChanged, (x: Error) => p.onErr(x.message));
  };

  return (
    <section className="panel hub-camp">
      <div className="hub-camp-hd">
        <b className="serif">{c.name}</b>
        <Tag tone={dm ? 'accent' : undefined}>{dm ? 'DM' : '玩家'}</Tag>
        <span className="tiny faint">{list.length} 场</span>
      </div>
      <div className="hub-list">
        {list.map((e) => (
          <div key={e.id} className="hub-row">
            <span className="nm">{e.name}{!!e.closed && <> <Tag>已归档</Tag></>}</span>
            <span className="tiny faint">{when(e.updated)}</span>
            <button className={'btn sm' + (e.closed ? '' : ' primary')} disabled={p.busy} onClick={() => void p.onEnter(e.id)}>{e.closed ? '查看回放' : '进入'}</button>
            {dm && <button className="btn ghost sm danger" onClick={() => remove(e)} title="删除该遭遇">删除</button>}
          </div>
        ))}
        {!list.length && <div className="small faint">{dm ? '暂无遭遇，可在下方新建。' : '暂无遭遇，等待 DM 创建。'}</div>}
      </div>
      {dm && (
        <form className="hub-new" onSubmit={(ev) => { ev.preventDefault(); void create(); }}>
          <input placeholder="输入新遭遇名称" value={name} onChange={(ev) => setName(ev.target.value)} />
          {list.length > 0 && (
            <select value={mapFrom} onChange={(ev) => setMapFrom(ev.target.value)} title="选择新遭遇的初始地图">
              <option value="">空白地图</option>
              {list.map((e) => <option key={e.id} value={e.id}>沿用「{e.name}」的地图</option>)}
            </select>
          )}
          <button className="btn sm" disabled={p.busy}>新建遭遇</button>
        </form>
      )}
    </section>
  );
}
