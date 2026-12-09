/**
 * 「资料库」页（LIBRARY.md 第七节）：这里的内容跟着你的账户走。
 *
 * - 你自己的卡都能用（第 2 期接上卡面那一层）；
 * - 挂到战役里才会对别人生效：新内容直接生效，覆盖官方规则的要 DM 点头；
 * - 名单里能看出「挂了哪几个团、现在是什么状态」。
 */
import { useEffect, useState } from 'react';
import { api, type Campaign } from '../lib/api';
import { useSync } from '../lib/sync';
import {
  hubNow, loadHub, newItemId, newPartId, removeLibraryItem, saveLibraryItem, shareItem, unshareItem,
  useLibrary, useLibraryVersion, type LibraryItem,
} from '../lib/library';
import { ItemTags, LibraryEditor, kindLabel } from '../components/LibraryEditor';
import { SearchPicker } from '../components/SearchPicker';
import { Dialog, Panel, Tag } from '../components/ui';
import type { Engine } from '../lib/engine';
import { isHomeruleKey } from '../../src/keys';

const STATE_CN: Record<string, [string, 'accent' | 'warn' | 'danger' | undefined]> = {
  auto: ['自动生效', 'accent'],
  pending: ['待 DM 启用', 'warn'],
  on: ['已启用', 'accent'],
  off: ['已停用', 'danger'],
};

const blankItem = (): LibraryItem => ({
  id: newItemId(), kind: 'homerule', name: '', text: '',
  parts: [{ id: newPartId(), key: '', sheet: { mods: [], grants: [], choices: [], resources: [] } }],
  by: 'hand', reviewed: true,
});

export function DataPanel({ engine }: { engine: Engine }) {
  const sync = useSync();
  const items = useLibrary();
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [edit, setEdit] = useState<LibraryItem | null>(null);
  const [shareOf, setShareOf] = useState<LibraryItem | null>(null);
  const [searching, setSearching] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!sync.user) { setCampaigns([]); return; }
    api<{ campaigns: Campaign[] }>('GET', 'campaigns')
      .then((r) => { setCampaigns(r.campaigns ?? []); for (const c of r.campaigns ?? []) void loadHub(c.id); }, (e: Error) => setErr(e.message));
  }, [sync.user]);

  if (!sync.user) {
    return (
      <div className="page">
        <Panel title="资料库">
          <p className="muted" style={{ margin: 0 }}>
            在此管理自定义规则内容（自制家规、官方规则覆写或能力数据补充）。资料库内容随账户云端保存，个人角色可直接使用；挂载至战役后可共享给其他成员。<b>请先登录账户（右上角）以使用此功能。</b>
          </p>
        </Panel>
      </div>
    );
  }

  const attachedCount = (id: string) => campaigns.filter((c) => (hubNow(c.id)?.attached ?? []).some((s) => s.itemId === id && s.item.id === id)).length;

  return (
    <div className="page stack">
      <div className="row">
        <h2 className="serif" style={{ margin: 0, fontWeight: 500 }}>资料库</h2>
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={() => setSearching(true)}>从 5etools 导入…</button>
        <button className="btn primary" onClick={() => setEdit(blankItem())}>新建</button>
      </div>
      {err && <div className="dangerline small">{err}</div>}

      <Panel title={`我的条目（${items.length} 条）`} flush>
        {!items.length ? <div className="empty">暂无自定义条目，可点击右上角「新建」或从 5etools 导入。</div> : (
          <table className="rows">
            <thead><tr><th>名称</th><th>类别</th><th>标签</th><th>所属战役</th><th /></tr></thead>
            <tbody>
              {items.map((it) => {
                const n = attachedCount(it.id);
                return (
                  <tr key={it.id}>
                    <td className="serif" style={{ minWidth: 120 }}>{it.name}{it.source ? <span className="tiny faint"> · {it.source}</span> : null}</td>
                    <td className="small muted">{kindLabel(it.kind)}</td>
                    <td><span className="row" style={{ gap: 4, flexWrap: 'wrap' }}><ItemTags item={it} /></span></td>
                    <td className="small">
                      {n ? <Tag tone="accent">{n} 个战役</Tag> : <span className="faint">仅自己可见</span>}
                    </td>
                    <td className="row" style={{ justifyContent: 'flex-end', gap: 4 }}>
                      <button className="btn ghost sm" onClick={() => setEdit(it)}>编辑</button>
                      <button className="btn ghost sm" onClick={() => setShareOf(it)}>挂载到战役…</button>
                      <button className="btn ghost sm danger" onClick={() => { if (confirm(`删除「${it.name}」？此操作将同时从已挂载的战役中移除该条目。`)) void removeLibraryItem(it.id); }}>删除</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Panel>

      {edit && (
        <LibraryEditor
          item={edit}
          engine={engine}
          onClose={() => setEdit(null)}
          onSave={async (it) => saveLibraryItem(it)}
          onDelete={items.some((x) => x.id === edit.id) ? () => { void removeLibraryItem(edit.id); setEdit(null); } : undefined}
        />
      )}
      {shareOf && <ShareDialog item={shareOf} campaigns={campaigns} onClose={() => setShareOf(null)} />}
      {searching && (
        <SearchPicker
          engine={engine}
          onPick={(draft) => { setSearching(false); setEdit(draft); }}
          onClose={() => setSearching(false)}
        />
      )}
    </div>
  );
}

/** 一条内容挂到哪些战役：勾上 = 挂；状态由服务器定（新内容自动，覆盖官方待审） */
function ShareDialog({ item, campaigns, onClose }: { item: LibraryItem; campaigns: Campaign[]; onClose: () => void }) {
  useLibraryVersion();
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const shareOf = (cid: string) => (hubNow(cid)?.attached ?? []).find((s) => s.itemId === item.id && s.item.id === item.id);
  const covers = (item.parts ?? []).filter((p) => !isHomeruleKey(p.key)).map((p) => p.key);

  const toggle = async (c: Campaign, on: boolean) => {
    setBusy(c.id); setErr(''); setMsg('');
    try {
      if (on) {
        const state = await shareItem(c.id, item.id);
        setMsg(state === 'pending'
          ? `已挂载至「${c.name}」，该条目覆盖了官方规则，需等待 DM 启用后方可对全团生效。`
          : `已挂载至「${c.name}」，新内容将立即对全团生效。`);
      } else {
        await unshareItem(c.id, item.id);
        setMsg(`已从「${c.name}」移除。`);
      }
    } catch (e) { setErr((e as Error).message); }
    setBusy('');
  };

  return (
    <Dialog title={`挂载「${item.name}」到战役`} onClose={onClose} footer={<>
      <span style={{ flex: 1 }} />
      <button className="btn" onClick={onClose}>关闭</button>
    </>}>
      <div className="stack" style={{ gap: 8 }}>
        {covers.length > 0 && (
          <div className="small muted">该条目覆盖了官方规则（{covers.join('、')}），挂载后需等待 DM 启用方可对全团生效，你的个人角色不受影响。</div>
        )}
        {!campaigns.length ? <div className="small muted">暂无已加入的战役。</div> : campaigns.map((c) => {
          const s = shareOf(c.id);
          const cn = s ? STATE_CN[s.state] : null;
          return (
            <label key={c.id} className="row small" style={{ gap: 8, alignItems: 'center' }}>
              <input type="checkbox" checked={!!s} disabled={busy === c.id} onChange={(e) => void toggle(c, e.target.checked)} />
              <span className="serif" style={{ minWidth: 120 }}>{c.name}</span>
              <Tag>{c.role === 'dm' ? 'DM' : '玩家'}</Tag>
              {cn && <Tag tone={cn[1]}>{cn[0]}</Tag>}
            </label>
          );
        })}
        {msg && <div className="small ok">{msg}</div>}
        {err && <div className="dangerline small">{err}</div>}
      </div>
    </Dialog>
  );
}
