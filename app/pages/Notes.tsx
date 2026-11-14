/**
 * 「备团」页：DM 的本地备团资料（一个 Markdown 文件夹）在这里看。
 *
 * 左边：资料夹（导入 / 刷新 / 设置）、收藏、最近、目录树；中间：标签页 + 正文；右边：本页大纲。
 * 资料只存在这台电脑的浏览器里，不上传；面板只读，改内容回文件夹改，改完点「刷新」。
 *
 * 快捷键：Ctrl+K 搜索；Alt+← / Alt+→ 后退前进；「只看这一节」时 ← / → 翻同级的上一节 / 下一节。
 * 链接：点击在当前标签里跳，Ctrl+点击 / 中键在新标签打开，鼠标停一会儿出预览。
 */
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { baseName, buildTree, findHeading, isImage, isPdf, sectionTokens, siblings, type Doc, type Heading, type Target, type TreeNode } from '../../src/notes';
import { Markdown, headingDomId, type MdCtx } from '../components/Markdown';
import { Dialog, Field } from '../components/ui';
import {
  activeTab, canLinkFolder, closeTab, fileUrl, goHistory, importDrop, importFileList, initNotes, linkFolder, locOf, openLoc, openVault,
  refreshVault, removeVault, replaceLoc, selectTab, togglePin, toggleStar, updateVault, useNotes, type Loc, type VaultInfo,
} from '../lib/notes';
import { Preview, type PreviewAt } from './notes/Preview';
import { SearchBox } from './notes/Search';

const typing = (e: KeyboardEvent) => {
  const el = e.target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
};

export function NotesPage() {
  const n = useNotes();
  const [searching, setSearching] = useState(false);
  const [settings, setSettings] = useState<VaultInfo | null>(null);
  const [msg, setMsg] = useState('');
  const [drag, setDrag] = useState(false);
  const [preview, setPreview] = useState<PreviewAt | null>(null);
  const timers = useRef<{ show?: ReturnType<typeof setTimeout>; hide?: ReturnType<typeof setTimeout> }>({});
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => { void initNotes(); }, []);

  const tab = n.view.tabs.find((t) => t.id === n.view.active);
  const loc = tab ? locOf(tab) : undefined;
  const v = n.vault;
  const doc = loc && v ? v.docs.get(loc.path) : undefined;
  const tree = useMemo(() => (v ? buildTree([...v.files.keys()]) : null), [v]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (v) setSearching(true); return; }
      if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); goHistory(e.key === 'ArrowLeft' ? -1 : 1); return; }
      if (e.key === 'Escape') setPreview(null);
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
  }, [v, n.vault]);

  const say = (p: Promise<string | null>) => { void p.then((m) => { if (m) { setMsg(m); setTimeout(() => setMsg(''), 6000); } }); };

  const open = (t: Target, newTab: boolean) => { setPreview(null); openLoc({ path: t.path, heading: t.heading?.id }, newTab); };
  const hover = (t: Target | null, el: HTMLElement | null) => {
    clearTimeout(timers.current.show);
    if (!t || !el) { clearTimeout(timers.current.hide); timers.current.hide = setTimeout(() => setPreview(null), 250); return; }
    clearTimeout(timers.current.hide);
    const box = el.getBoundingClientRect();
    timers.current.show = setTimeout(() => setPreview({ t, box }), 350);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDrag(false);
    if (e.dataTransfer.items.length) say(importDrop(e.dataTransfer));
  };

  const info = n.vaults.find((x) => x.id === n.current);

  return (
    <div
      className={'notes' + (drag ? ' dragging' : '')}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrag(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDrag(false); }}
      onDrop={onDrop}
    >
      <input
        ref={fileInput} type="file" hidden multiple
        {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
        onChange={(e) => { if (e.target.files?.length) say(importFileList(e.target.files)); e.target.value = ''; }}
      />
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

      <section className="nt-center">
        {!n.ready ? <div className="empty">正在读取…</div>
          : !v ? <Welcome onPick={() => fileInput.current?.click()} onLink={canLinkFolder() ? () => say(linkFolder()) : undefined} />
            : (
              <>
                <Tabs />
                {tab && loc ? <DocPane key={tab.id} loc={loc} doc={doc} canBack={tab.pos > 0} canFwd={tab.pos < tab.stack.length - 1} starred={n.view.starred.includes(loc.path)}
                  ctx={doc ? { vault: v, doc, open, hover, url: fileUrl } : null} />
                  : <div className="empty">左边点一个文件，或者按 Ctrl+K 搜。</div>}
              </>
            )}
      </section>

      <aside className="nt-outline">
        {doc && loc && <Outline doc={doc} loc={loc} />}
      </aside>

      {drag && <div className="nt-drop">松开鼠标，导入这个文件夹</div>}
      {searching && v && <SearchBox vault={v} recent={n.view.recent} onOpen={(l, nt) => openLoc(l, nt)} onClose={() => setSearching(false)} />}
      {preview && v && (
        <Preview at={preview} vault={v} onOpen={open}
          onEnter={() => clearTimeout(timers.current.hide)} onLeave={() => hover(null, null)} />
      )}
      {settings && <VaultSettings info={settings} files={v ? [...v.docs.keys()] : []} onClose={() => setSettings(null)} />}
    </div>
  );
}

function Welcome({ onPick, onLink }: { onPick: () => void; onLink?: () => void }) {
  return (
    <div className="nt-welcome">
      <h2 className="serif">备团资料</h2>
      <p>把你电脑上放备团资料的文件夹（Markdown 文件，Obsidian 库也行）导进来，在这里看：目录、搜索、标签页、链接预览。</p>
      <ul className="muted">
        <li>资料只存在这台电脑的浏览器里，<b>不会上传</b>；换电脑要重新导入。</li>
        <li>面板只读，不会改你的文件。改了文件回来点「刷新」（关联文件夹才有）或重新导入。</li>
        <li>认 <code>[[文件名]]</code>、<code>[[文件名#标题]]</code>、普通 Markdown 链接，以及写成 <code>`路径.md`</code> 的引用。</li>
        <li>点开头的文件夹（<code>.git</code>、<code>.obsidian</code>）不导入；单个文件超过 5 MB 跳过。</li>
      </ul>
      <div className="row" style={{ gap: 8, justifyContent: 'center' }}>
        {onLink && <button className="btn primary" onClick={onLink}>关联文件夹…</button>}
        <button className={'btn' + (onLink ? '' : ' primary')} onClick={onPick}>导入文件夹…</button>
      </div>
      <p className="muted small">也可以直接把文件夹拖到这个页面上。{onLink ? '「关联」会记住文件夹，之后一键刷新；「导入」是一次性的。' : '这个浏览器不支持关联文件夹（Chrome / Edge 支持），改了文件要重新导入。'}</p>
    </div>
  );
}

function SideList({ title, paths, v, cur }: { title: string; paths: string[]; v: NonNullable<ReturnType<typeof useNotes>['vault']>; cur?: string }) {
  if (!paths.length) return null;
  return (
    <>
      <div className="nt-side-h">{title}</div>
      {paths.map((p) => (
        <button key={p} className={'nt-file' + (p === cur ? ' cur' : '')} title={p}
          onClick={(e) => openLoc({ path: p }, e.ctrlKey || e.metaKey)} onAuxClick={(e) => { if (e.button === 1) openLoc({ path: p }, true); }}>
          {v.docs.get(p)?.title ?? baseName(p)}
        </button>
      ))}
    </>
  );
}

function Tree({ root, cur, v }: { root: TreeNode; cur?: string; v: NonNullable<ReturnType<typeof useNotes>['vault']> }) {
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
        onClick={(e) => openLoc({ path: node.path }, e.ctrlKey || e.metaKey)} onAuxClick={(e) => { if (e.button === 1) openLoc({ path: node.path }, true); }}>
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
  const [name, setName] = useState(info.name);
  const [home, setHome] = useState(info.home ?? '');
  const [auto, setAuto] = useState(info.autoLink);
  const [sure, setSure] = useState(false);
  const save = async () => { await updateVault(info.id, { name: name.trim() || info.name, home: home || undefined, autoLink: auto }); onClose(); };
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
