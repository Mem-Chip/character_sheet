/**
 * 「备团」页与备团面板：DM 的本地备团资料（一个 Markdown 文件夹）在这里看。
 *
 * - NotesPage：完整三栏（左栏资料夹 + 目录树、中间标签页 + 正文、右栏本页大纲）。
 * - NotesPanel（compact）：战斗页右侧抽屉用的紧凑版（标签页、正文、搜索、目录收进下拉框）。
 * - 资料只存在这台电脑的浏览器里，不上传；面板只读，改内容回文件夹改，改完点「刷新」（关联文件夹回到页面时也会自动比对刷新）。
 *
 * 快捷键：Ctrl+K 搜索；Alt+← / Alt+→ 后退前进；「只看这一节」时 ← / → 翻同级的上一节 / 下一节。
 * 抽屉模式下快捷键只在焦点在抽屉里时生效，不抢战斗页的方向键。
 * 链接：点击在当前标签里跳，Ctrl+点击 / 中键在新标签打开，鼠标停一会儿出预览，预览开着按 Ctrl 固定成浮窗。
 */
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { baseName, buildTree, findHeading, isImage, isPdf, sectionTokens, siblings, type Doc, type Heading, type Target, type TreeNode } from '../../src/notes';
import { Markdown, headingDomId, type MdCtx } from '../components/Markdown';
import { Dialog, Field } from '../components/ui';
import { api, type Campaign } from '../lib/api';
import { useSync } from '../lib/sync';
import {
  activeTab, canLinkFolder, closeTab, fileUrl, goHistory, importDrop, importFileList, initNotes, linkFolder, locOf, openLoc, openVault,
  refreshVault, removeVault, replaceLoc, selectTab, togglePin, toggleStar, updateVault, useNotes, type Loc, type VaultInfo,
} from '../lib/notes';
import { clearHoverNote, hoverNote, NotesPreviewLayer } from './notes/Preview';
import { SearchBox } from './notes/Search';

const typing = (e: KeyboardEvent) => {
  const el = e.target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

/** 弹出成单独窗口（双屏用） */
export function openNotesWindow(): void {
  const u = new URL(window.location.href);
  u.search = '?notes=1';
  u.hash = '';
  window.open(u.href, 'dnd2024-notes', 'width=1100,height=800,resizable=yes');
}

export interface NotesPanelProps {
  compact?: boolean;
  standalone?: boolean;
  /** 抽屉或分屏里用：false 时不响应快捷键 */
  active?: boolean;
  /** 面板变成可见时是否自动聚焦（抽屉打开时默认 true；分屏时 false 免得抢左半边焦点） */
  autoFocus?: boolean;
  onClose?: () => void;
}

function useNotesUi({ compact = false, active = true, autoFocus = compact && active }: { compact?: boolean; active?: boolean; autoFocus?: boolean }) {
  const n = useNotes();
  const [searching, setSearching] = useState(false);
  const [settings, setSettings] = useState<VaultInfo | null>(null);
  const [msg, setMsg] = useState('');
  const [drag, setDrag] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => { void initNotes(); }, []);

  // 抽屉打开时自动聚焦，打开就能按 Ctrl+K 搜
  useEffect(() => {
    if (compact && active && autoFocus) panelRef.current?.focus({ preventScroll: true });
  }, [compact, active, autoFocus]);

  const tab = n.view.tabs.find((t) => t.id === n.view.active);
  const loc = tab ? locOf(tab) : undefined;
  const v = n.vault;
  const doc = loc && v ? v.docs.get(loc.path) : undefined;
  const tree = useMemo(() => (v ? buildTree([...v.files.keys()]) : null), [v]);
  const info = n.vaults.find((x) => x.id === n.current);

  useEffect(() => {
    if (!active) return;
    const on = (e: KeyboardEvent) => {
      if (compact) {
        const el = document.activeElement;
        if (!panelRef.current || !el || !panelRef.current.contains(el)) return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (v) setSearching(true); return; }
      if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); goHistory(e.key === 'ArrowLeft' ? -1 : 1); return; }
      if (typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = activeTab();
      const l = t && locOf(t);
      const d = l && n.vault?.docs.get(l.path);
      if (!l?.focus || !l.heading || !d) return;
      const h = findHeading(d, l.heading);
      if (!h) return;
      const s = siblings(d, h);
      const to = e.key === 'ArrowLeft' ? s.prev : e.key === 'ArrowRight' ? s.next : undefined;
      if (to) { e.preventDefault(); replaceLoc({ ...l, heading: to.id }); }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [v, n.vault, compact, active]);

  const say = (p: Promise<string | null>) => { void p.then((m) => { if (m) { setMsg(m); setTimeout(() => setMsg(''), 6000); } }); };
  const open = (t: Target, newTab: boolean) => { clearHoverNote(); openLoc({ path: t.path, heading: t.heading?.id }, newTab); };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDrag(false);
    if (e.dataTransfer.items.length) say(importDrop(e.dataTransfer));
  };

  const dragProps = {
    onDragOver: (e: DragEvent) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrag(true); } },
    onDragLeave: (e: DragEvent) => { if (e.currentTarget === e.target) setDrag(false); },
    onDrop,
  };

  const fileInputEl = (
    <input
      ref={fileInput} type="file" hidden multiple
      {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
      onChange={(e) => { if (e.target.files?.length) say(importFileList(e.target.files)); e.target.value = ''; }}
    />
  );

  const modals = (
    <>
      {drag && <div className="nt-drop">松开鼠标，导入这个文件夹</div>}
      {searching && v && <SearchBox vault={v} recent={n.view.recent} onOpen={(l, nt) => openLoc(l, nt)} onClose={() => setSearching(false)} />}
      {settings && <VaultSettings info={settings} files={v ? [...v.docs.keys()] : []} onClose={() => setSettings(null)} />}
    </>
  );

  return {
    n, v, info, tab, loc, doc, tree, msg, drag, fileInput, panelRef,
    searching, setSearching, setSettings, say, open, dragProps, fileInputEl, modals,
  };
}

type NotesUi = ReturnType<typeof useNotesUi>;

export function NotesPage({ standalone = false }: { standalone?: boolean }) {
  const ui = useNotesUi({ active: true });
  const { n, v, info, loc, doc, tree, msg, fileInput, setSearching, setSettings, say, open, dragProps, fileInputEl, modals } = ui;

  return (
    <div className={'notes' + (ui.drag ? ' dragging' : '')} {...dragProps}>
      {fileInputEl}
      <aside className="nt-side">
        <div className="nt-vault">
          {n.vaults.length > 0 && (
            <select value={n.current ?? ''} onChange={(e) => void openVault(e.target.value)} aria-label="资料夹">
              {n.vaults.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          )}
          {info && <button className="btn ghost sm" title="资料夹设置" onClick={() => setSettings(info)}>设置</button>}
        </div>
        <div className="nt-actions">
          {info?.handle && <button className="btn sm" disabled={!!n.busy} title="重新读一遍关联的文件夹（只读改过的文件）" onClick={() => say(refreshVault(info.id))}>刷新</button>}
          {canLinkFolder() && <button className="btn sm" disabled={!!n.busy} title="选一个文件夹，浏览器会记住它，之后点「刷新」就能更新" onClick={() => say(linkFolder())}>关联文件夹…</button>}
          <button className="btn sm" disabled={!!n.busy} title="一次性导入：之后文件夹改了要重新导入" onClick={() => fileInput.current?.click()}>导入文件夹…</button>
          {!standalone && <button className="btn sm" title="弹出成单独窗口（双屏用）" onClick={openNotesWindow}>独立窗口</button>}
        </div>
        {(n.busy || msg || n.error) && <div className={'small ' + (n.error ? 'dangerline' : 'muted')} style={{ padding: '0 10px 6px' }}>{n.busy || n.error || msg}</div>}
        {v && (
          <>
            <button className="nt-searchbtn" onClick={() => setSearching(true)}><span>搜索…</span><kbd>Ctrl K</kbd></button>
            <div className="nt-side-scroll">
              {n.view.starred.length > 0 && <SideList title="收藏" paths={n.view.starred.filter((p) => v.files.has(p))} v={v} cur={loc?.path} />}
              {n.view.recent.length > 0 && <SideList title="最近打开" paths={n.view.recent.filter((p) => v.files.has(p)).slice(0, 6)} v={v} cur={loc?.path} />}
              <div className="nt-side-h">全部文件 <span className="muted">（{v.files.size}）</span></div>
              {tree && <Tree root={tree} cur={loc?.path} v={v} />}
            </div>
          </>
        )}
      </aside>

      <section ref={ui.panelRef} className="nt-center">
        <NotesCenter ui={ui} />
      </section>

      <aside className="nt-outline">
        {doc && loc && <Outline doc={doc} loc={loc} />}
      </aside>

      {modals}
      <NotesPreviewLayer vault={v} vaultId={n.current} onOpen={open} />
    </div>
  );
}

/** 抽屉 / 独立面板用的备团视图（不含左栏和右栏大纲；compact 模式把目录树收进下拉框） */
export function NotesPanel({ compact = false, standalone = false, active = true, autoFocus, onClose }: NotesPanelProps) {
  const ui = useNotesUi({ compact, active, autoFocus });
  return (
    <section
      ref={ui.panelRef}
      tabIndex={compact ? -1 : undefined}
      className={'nt-center' + (compact ? ' compact' : '') + (ui.drag ? ' dragging' : '')}
      {...ui.dragProps}
    >
      {ui.fileInputEl}
      {compact && <CompactBar ui={ui} standalone={standalone} onClose={onClose} />}
      {(ui.n.busy || ui.msg || ui.n.error) && compact && (
        <div className={'small ' + (ui.n.error ? 'dangerline' : 'muted')} style={{ padding: '4px 10px', borderBottom: '1px solid var(--line)' }}>
          {ui.n.busy || ui.n.error || ui.msg}
        </div>
      )}
      <NotesCenter ui={ui} compact={compact} />
      {ui.modals}
    </section>
  );
}

function CompactBar({ ui, standalone, onClose }: { ui: NotesUi; standalone?: boolean; onClose?: () => void }) {
  const { n, v, info, loc, tree, fileInput, setSearching, setSettings, say } = ui;
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); } };
    window.addEventListener('mousedown', off);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('mousedown', off); window.removeEventListener('keydown', esc); };
  }, [open]);

  return (
    <div className="nt-compact-bar">
      <div className="nt-tree-wrap" ref={wrap}>
        <button className={'btn sm' + (open ? ' on' : '')} onClick={() => setOpen((x) => !x)} aria-expanded={open} title="浏览目录与切换资料夹">
          ▾ {info?.name ?? '目录'}
        </button>
        {open && (
          <div className="nt-tree-pop panel">
            <div className="nt-vault">
              {n.vaults.length > 0 && (
                <select value={n.current ?? ''} onChange={(e) => void openVault(e.target.value)} aria-label="资料夹">
                  {n.vaults.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              )}
              {info && <button className="btn ghost sm" onClick={() => { setOpen(false); setSettings(info); }}>设置</button>}
            </div>
            <div className="nt-actions">
              {info?.handle && <button className="btn sm" disabled={!!n.busy} onClick={() => say(refreshVault(info.id))}>刷新</button>}
              {canLinkFolder() && <button className="btn sm" disabled={!!n.busy} onClick={() => say(linkFolder())}>关联…</button>}
              <button className="btn sm" disabled={!!n.busy} onClick={() => fileInput.current?.click()}>导入…</button>
            </div>
            {v && (
              <div className="nt-side-scroll">
                {n.view.starred.length > 0 && <SideList title="收藏" paths={n.view.starred.filter((p) => v.files.has(p))} v={v} cur={loc?.path} onPick={() => setOpen(false)} />}
                {n.view.recent.length > 0 && <SideList title="最近打开" paths={n.view.recent.filter((p) => v.files.has(p)).slice(0, 6)} v={v} cur={loc?.path} onPick={() => setOpen(false)} />}
                <div className="nt-side-h">全部文件 <span className="muted">（{v.files.size}）</span></div>
                {tree && <Tree root={tree} cur={loc?.path} v={v} onPick={() => setOpen(false)} />}
              </div>
            )}
          </div>
        )}
      </div>
      {v && (
        <button className="nt-searchbtn compact" onClick={() => setSearching(true)}>
          <span>搜索…</span><kbd>Ctrl K</kbd>
        </button>
      )}
      {info?.handle && <button className="btn ghost sm" disabled={!!n.busy} title="刷新关联的文件夹" onClick={() => say(refreshVault(info.id))}>刷新</button>}
      {!standalone && <button className="btn ghost sm" title="弹出成单独窗口（双屏用）" onClick={openNotesWindow}>弹出</button>}
      {onClose && <button className="btn ghost sm" onClick={onClose}>收起</button>}
    </div>
  );
}

function NotesCenter({ ui, compact = false }: { ui: NotesUi; compact?: boolean }) {
  const { n, v, tab, loc, doc, fileInput, say, open } = ui;
  if (!n.ready) return <div className="empty">正在读取…</div>;
  if (!v) return <Welcome compact={compact} onPick={() => fileInput.current?.click()} onLink={canLinkFolder() ? () => say(linkFolder()) : undefined} />;
  return (
    <>
      <Tabs />
      {tab && loc ? (
        <DocPane
          key={tab.id} loc={loc} doc={doc}
          canBack={tab.pos > 0} canFwd={tab.pos < tab.stack.length - 1}
          starred={n.view.starred.includes(loc.path)}
          ctx={doc ? { vault: v, doc, open, hover: hoverNote, url: fileUrl } : null}
        />
      ) : (
        <div className="empty">{compact ? '点左上角目录选一个文件，或者按 Ctrl+K 搜。' : '左边点一个文件，或者按 Ctrl+K 搜。'}</div>
      )}
    </>
  );
}

function Welcome({ compact, onPick, onLink }: { compact?: boolean; onPick: () => void; onLink?: () => void }) {
  return (
    <div className={'nt-welcome' + (compact ? ' compact' : '')}>
      <h2 className="serif">备团资料</h2>
      <p>把你电脑上放备团资料的文件夹（Markdown 文件，Obsidian 库也行）导进来，在这里看：目录、搜索、标签页、链接预览。</p>
      {!compact && (
        <ul className="muted">
          <li>资料只存在这台电脑的浏览器里，<b>不会上传</b>；换电脑要重新导入。</li>
          <li>面板只读，不会改你的文件。改了文件回来点「刷新」（关联文件夹才有）或重新导入。</li>
          <li>认 <code>[[文件名]]</code>、<code>[[文件名#标题]]</code>、普通 Markdown 链接，以及写成 <code>`路径.md`</code> 的引用。</li>
          <li>点开头的文件夹（<code>.git</code>、<code>.obsidian</code>）不导入；单个文件超过 5 MB 跳过。</li>
        </ul>
      )}
      <div className="row" style={{ gap: 8, justifyContent: 'center' }}>
        {onLink && <button className="btn primary" onClick={onLink}>关联文件夹…</button>}
        <button className={'btn' + (onLink ? '' : ' primary')} onClick={onPick}>导入文件夹…</button>
      </div>
      <p className="muted small">也可以直接把文件夹拖进来。{onLink ? '「关联」会记住文件夹，之后一键刷新；「导入」是一次性的。' : '这个浏览器不支持关联文件夹（Chrome / Edge 支持），改了文件要重新导入。'}</p>
    </div>
  );
}

function SideList({ title, paths, v, cur, onPick }: {
  title: string; paths: string[]; v: NonNullable<ReturnType<typeof useNotes>['vault']>; cur?: string; onPick?: () => void;
}) {
  if (!paths.length) return null;
  return (
    <>
      <div className="nt-side-h">{title}</div>
      {paths.map((p) => (
        <button key={p} className={'nt-file' + (p === cur ? ' cur' : '')} title={p}
          onClick={(e) => { openLoc({ path: p }, e.ctrlKey || e.metaKey); onPick?.(); }}
          onAuxClick={(e) => { if (e.button === 1) { openLoc({ path: p }, true); onPick?.(); } }}>
          {v.docs.get(p)?.title ?? baseName(p)}
        </button>
      ))}
    </>
  );
}

function Tree({ root, cur, v, onPick }: {
  root: TreeNode; cur?: string; v: NonNullable<ReturnType<typeof useNotes>['vault']>; onPick?: () => void;
}) {
  const [shut, setShut] = useState<Set<string>>(() => new Set());
  // 当前文件所在的目录总是展开
  useEffect(() => {
    if (!cur) return;
    setShut((s) => { const next = new Set(s); let changed = false; for (const d of [...s]) if (cur.startsWith(d + '/')) { next.delete(d); changed = true; } return changed ? next : s; });
  }, [cur]);
  const row = (node: TreeNode, depth: number): ReactNode => {
    if (node.dir) {
      const closed = shut.has(node.path);
      return (
        <div key={'d' + node.path}>
          <button className="nt-dir" style={{ paddingLeft: 8 + depth * 12 }} onClick={() => setShut((s) => { const x = new Set(s); if (closed) x.delete(node.path); else x.add(node.path); return x; })}>
            <span className="nt-caret">{closed ? '▸' : '▾'}</span>{node.name}
          </button>
          {!closed && node.children.map((c) => row(c, depth + 1))}
        </div>
      );
    }
    const kind = v.docs.has(node.path) ? '' : isImage(node.path) ? ' img' : ' other';
    return (
      <button key={node.path} className={'nt-file' + kind + (node.path === cur ? ' cur' : '')} style={{ paddingLeft: 20 + depth * 12 }} title={node.path}
        onClick={(e) => { openLoc({ path: node.path }, e.ctrlKey || e.metaKey); onPick?.(); }}
        onAuxClick={(e) => { if (e.button === 1) { openLoc({ path: node.path }, true); onPick?.(); } }}>
        {node.name.replace(/\.(md|markdown)$/i, '')}
      </button>
    );
  };
  return <div className="nt-tree">{root.children.map((c) => row(c, 0))}</div>;
}

function Tabs() {
  const n = useNotes();
  return (
    <div className="nt-tabs" role="tablist">
      {n.view.tabs.map((t) => {
        const l = locOf(t);
        const d = n.vault?.docs.get(l.path);
        const h = l.heading && d ? findHeading(d, l.heading) : undefined;
        const label = (d?.title ?? baseName(l.path)) + (l.focus && h ? ` › ${h.text}` : '');
        return (
          <div key={t.id} role="tab" aria-selected={t.id === n.view.active} className={'nt-tab' + (t.id === n.view.active ? ' on' : '') + (t.pinned ? ' pinned' : '')}
            title={l.path} onClick={() => selectTab(t.id)} onAuxClick={(e) => { if (e.button === 1 && !t.pinned) closeTab(t.id); }}
            onDoubleClick={() => togglePin(t.id)}>
            {t.pinned && <span className="nt-pin" aria-label="已置顶">📌</span>}
            <span className="nt-tab-t">{label}</span>
            {!t.pinned && <button className="nt-tab-x" aria-label="关闭标签" onClick={(e) => { e.stopPropagation(); closeTab(t.id); }}>×</button>}
          </div>
        );
      })}
      {n.view.tabs.length > 0 && <span className="nt-tabs-hint muted small">双击标签置顶</span>}
    </div>
  );
}

function DocPane({ loc, doc, ctx, canBack, canFwd, starred }: { loc: Loc; doc?: Doc; ctx: MdCtx | null; canBack: boolean; canFwd: boolean; starred: boolean }) {
  const body = useRef<HTMLDivElement>(null);
  const heading = doc && loc.heading ? findHeading(doc, loc.heading) : undefined;
  const focus = !!(loc.focus && heading && doc);
  const tokens = doc ? (focus ? sectionTokens(doc, heading!) : doc.tokens) : [];
  const sib = focus ? siblings(doc!, heading!) : {};

  // 换位置：跳到标题，没有标题就回到顶上
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    if (heading && !focus) document.getElementById(headingDomId(undefined, heading.id))?.scrollIntoView({ block: 'start' });
    else el.scrollTop = 0;
  }, [loc.path, loc.heading, loc.focus]);

  const crumbs = loc.path.split('/');
  const url = !doc ? fileUrl(loc.path) : null;
  return (
    <div className="nt-pane">
      <div className="nt-bar">
        <button className="btn ghost sm" disabled={!canBack} onClick={() => goHistory(-1)} title="后退（Alt+←）">‹</button>
        <button className="btn ghost sm" disabled={!canFwd} onClick={() => goHistory(1)} title="前进（Alt+→）">›</button>
        <span className="nt-crumbs muted small">{crumbs.map((c, i) => <span key={i}>{i > 0 && ' / '}{c}</span>)}</span>
        <span className="spacer" />
        {heading && doc && (
          <button className={'btn sm' + (focus ? ' on' : '')} onClick={() => replaceLoc({ ...loc, focus: !focus })} title="只显示这一节，用 ← → 翻同级的上一节、下一节">
            {focus ? '看全文' : '只看这一节'}
          </button>
        )}
        <button className={'btn ghost sm' + (starred ? ' on' : '')} onClick={() => toggleStar(loc.path)} title={starred ? '取消收藏' : '收藏到左边'}>{starred ? '★ 已收藏' : '☆ 收藏'}</button>
      </div>
      <div className="nt-body" ref={body}>
        {doc && ctx ? (
          <article className="nt-doc">
            {doc.type && !focus && <div className="nt-type"><span className="tag">{doc.type}</span>{doc.aliases.length > 0 && <span className="muted small">又名：{doc.aliases.join('、')}</span>}</div>}
            <Markdown tokens={tokens} ctx={ctx} />
            {focus && (
              <div className="nt-secnav">
                <button className="btn" disabled={!sib.prev} onClick={() => sib.prev && replaceLoc({ ...loc, heading: sib.prev.id })}>‹ {sib.prev?.text ?? '没有了'}</button>
                <button className="btn" disabled={!sib.next} onClick={() => sib.next && replaceLoc({ ...loc, heading: sib.next.id })}>{sib.next?.text ?? '没有了'} ›</button>
              </div>
            )}
          </article>
        ) : url && isImage(loc.path) ? <img className="nt-img" src={url} alt={loc.path} />
          : url && isPdf(loc.path) ? <iframe className="nt-pdf" src={url} title={loc.path} />
            : <div className="empty">这个文件没法显示。</div>}
      </div>
    </div>
  );
}

function Outline({ doc, loc }: { doc: Doc; loc: Loc }) {
  const [cur, setCur] = useState<string | null>(null);
  const hs = doc.headings.filter((h) => h.level <= 4);
  const top = Math.min(...hs.map((h) => h.level));
  // 跟着正文滚动高亮当前那一节
  useEffect(() => {
    const body = document.querySelector('.nt-body');
    if (!body) return;
    const on = () => {
      const y = body.getBoundingClientRect().top + 80;
      let hit: string | null = null;
      for (const h of hs) { const el = document.getElementById(headingDomId(undefined, h.id)); if (el && el.getBoundingClientRect().top <= y) hit = h.id; }
      setCur(hit);
    };
    on();
    body.addEventListener('scroll', on, { passive: true });
    return () => body.removeEventListener('scroll', on);
  }, [doc, loc.focus, loc.heading]);
  if (!hs.length) return <div className="muted small" style={{ padding: 12 }}>这个文件没有标题</div>;
  const go = (h: Heading) => {
    if (loc.focus) replaceLoc({ ...loc, heading: h.id });
    else document.getElementById(headingDomId(undefined, h.id))?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };
  const active = loc.focus ? loc.heading : cur;
  return (
    <nav className="nt-toc">
      <div className="nt-side-h">本页大纲</div>
      {hs.map((h) => (
        <button key={h.id} className={'nt-toc-i' + (h.id === active ? ' cur' : '')} style={{ paddingLeft: 10 + (h.level - top) * 12 }} title={h.text}
          onClick={() => go(h)} onDoubleClick={() => replaceLoc({ path: loc.path, heading: h.id, focus: true })}>
          {h.text}
        </button>
      ))}
      <div className="muted small" style={{ padding: '8px 10px' }}>双击某一节：只看这一节</div>
    </nav>
  );
}

function VaultSettings({ info, files, onClose }: { info: VaultInfo; files: string[]; onClose: () => void }) {
  const sync = useSync();
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [name, setName] = useState(info.name);
  const [home, setHome] = useState(info.home ?? '');
  const [campaignId, setCampaignId] = useState(info.campaignId ?? '');
  const [auto, setAuto] = useState(info.autoLink);
  const [sure, setSure] = useState(false);

  useEffect(() => {
    if (!sync.user) { setCampaigns([]); return; }
    let alive = true;
    api<{ campaigns: Campaign[] }>('GET', 'campaigns')
      .then((r) => { if (alive) setCampaigns(r.campaigns ?? []); }, () => { if (alive) setCampaigns([]); });
    return () => { alive = false; };
  }, [sync.user]);

  const save = async () => {
    await updateVault(info.id, {
      name: name.trim() || info.name,
      home: home || undefined,
      autoLink: auto,
      campaignId: campaignId || undefined,
    });
    onClose();
  };

  return (
    <Dialog title="资料夹设置" onClose={onClose} footer={<>
      <button className="btn danger" onClick={() => { if (!sure) { setSure(true); return; } void removeVault(info.id).then(onClose); }}>{sure ? '确定从浏览器里移除？' : '从浏览器里移除'}</button>
      <span style={{ flex: 1 }} />
      <button className="btn" onClick={onClose}>取消</button>
      <button className="btn primary" onClick={() => void save()}>保存</button>
    </>}>
      <Field label="名字"><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="首页（打开资料夹、没有标签时先显示的）">
        <select value={home} onChange={(e) => setHome(e.target.value)}>
          <option value="">自动（根目录的「当前状态」「README」之类）</option>
          {files.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      </Field>
      <Field label="绑到战役（进这个战役的遭遇时默认打开它；只存在本机）">
        <select value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
          <option value="">不绑定</option>
          {campaignId && !campaigns.some((c) => c.id === campaignId) && (
            <option value={campaignId}>已绑定的战役（{campaignId}）</option>
          )}
          {campaigns.map((c) => (
            <option key={c.id} value={c.id}>{c.name}{c.role === 'dm' ? '' : '（玩家）'}</option>
          ))}
        </select>
      </Field>
      {!sync.user && <div className="muted small">登录后可选你加入的战役。</div>}
      <label className="row" style={{ gap: 6 }}>
        <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
        正文里出现人物、地点的名字时自动加链接（看文件头的 <code>type: 人物</code> / <code>地点</code>，和 <code>aliases</code>）
      </label>
      <p className="muted small" style={{ margin: 0 }}>
        {info.fileCount} 个文件，{new Date(info.importedAt).toLocaleString()} {info.handle ? '刷新' : '导入'}。
        {info.handle ? '已关联文件夹，左边「刷新」会重读改过的文件。' : '一次性导入的；文件夹改了要重新导入。'}
        「移除」只删浏览器里存的这一份，不动你硬盘上的文件夹。
      </p>
    </Dialog>
  );
}
