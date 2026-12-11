/**
 * 「资料库」页（LIBRARY.md 第七节）：这里的内容跟着你的账户走。
 *
 * - 只有一个入口「新建…」：先选新资源 / 覆盖规则（NewItemDialog），再进编辑器；
 * - 新资源要在人物卡上自己添加；覆盖规则放进战役后对战役里所有角色生效（玩家放进去的要 DM 启用）；
 * - 名单里能看出「放进了哪几个团、现在是什么状态」。
 */
import { useEffect, useState } from 'react';
import { api, type Campaign } from '../lib/api';
import { useSync } from '../lib/sync';
import {
  hubNow, loadHub, removeLibraryItem, saveLibraryItem, shareItem, unshareItem,
  useLibrary, useLibraryVersion, type LibraryItem,
} from '../lib/library';
import { ItemTags, LibraryEditor, kindLabel } from '../components/LibraryEditor';
import { NewItemDialog } from '../components/NewItemDialog';
import { Dialog, Panel, Tag } from '../components/ui';
import type { Engine } from '../lib/engine';
import { isHomeruleKey } from '../../src/keys';
import { modeOf } from '../../src/library';

const STATE_CN: Record<string, [string, 'accent' | 'warn' | 'danger' | undefined]> = {
  auto: ['自动生效', 'accent'],
  pending: ['待 DM 启用', 'warn'],
  on: ['已启用', 'accent'],
  off: ['已停用', 'danger'],
};

export function DataPanel({ engine }: { engine: Engine }) {
  const sync = useSync();
  const items = useLibrary();
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [edit, setEdit] = useState<LibraryItem | null>(null);
  const [shareOf, setShareOf] = useState<LibraryItem | null>(null);
  const [creating, setCreating] = useState(false);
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
            这里存你自己写的内容：新资源（自制的专长、法术、子职……）和覆盖规则（改官方的某一条、全体家规）。内容跟着账户走，放进战役后战役成员也能用。<b>请先登录账户（右上角）以使用此功能。</b>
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
        <button className="btn primary" onClick={() => setCreating(true)}>新建…</button>
      </div>
      {err && <div className="dangerline small">{err}</div>}

      <Panel title={`我的条目（${items.length} 条）`} flush>
        {!items.length ? <div className="empty">还没有内容。点右上角「新建…」，选新资源或覆盖规则。</div> : (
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
                      {n ? <Tag tone="accent">{n} 个战役</Tag> : <span className="faint">只有自己</span>}
                    </td>
                    <td className="row" style={{ justifyContent: 'flex-end', gap: 4 }}>
                      <button className="btn ghost sm" onClick={() => setEdit(it)}>编辑</button>
                      <button className="btn ghost sm" onClick={() => setShareOf(it)}>放进战役…</button>
                      <button className="btn ghost sm danger" onClick={() => { if (confirm(`删除「${it.name}」？放进过的战役里也会一起去掉。`)) void removeLibraryItem(it.id); }}>删除</button>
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
      {creating && (
        <NewItemDialog
          engine={engine}
          onPick={(draft) => { setCreating(false); setEdit(draft); }}
          onClose={() => setCreating(false)}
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
  const isNew = modeOf(item) === 'new';

  const toggle = async (c: Campaign, on: boolean) => {
    setBusy(c.id); setErr(''); setMsg('');
    try {
      if (on) {
        const state = await shareItem(c.id, item.id);
        setMsg(state === 'pending'
          ? `已放进「${c.name}」，等 DM 启用后生效。`
          : isNew ? `已放进「${c.name}」，成员可以在人物卡上添加。` : `已放进「${c.name}」，对战役里所有角色生效。`);
      } else {
        await unshareItem(c.id, item.id);
        setMsg(`已从「${c.name}」拿出。`);
      }
    } catch (e) { setErr((e as Error).message); }
    setBusy('');
  };

  return (
    <Dialog title={`把「${item.name}」放进战役`} onClose={onClose} footer={<>
      <span style={{ flex: 1 }} />
      <button className="btn" onClick={onClose}>关闭</button>
    </>}>
      <div className="stack" style={{ gap: 8 }}>
        {covers.length > 0 ? (
          <div className="small muted">{isNew ? `引进的是官方条目（${covers.join('、')}），放进后要 DM 启用，成员才能在人物卡上选到。` : `覆盖了官方规则（${covers.join('、')}）：你是 DM 的战役直接生效，否则要 DM 启用。`}</div>
        ) : !isNew && (
          <div className="small muted">对战役里所有角色生效：你是 DM 的战役直接生效，否则要 DM 启用。</div>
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
