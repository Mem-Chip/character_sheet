/**
 * 备团面板的 Ctrl+K 搜索框：文件名、别名、标题、正文一起搜。
 * ↑↓ 选，回车打开，Ctrl+回车在新标签打开，Esc 关。没输入时列最近打开的。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { baseName, search, type Hit, type Vault } from '../../../src/notes';
import type { Loc } from '../../lib/notes';

export function SearchBox({ vault, recent, onOpen, onClose }: {
  vault: Vault; recent: string[]; onOpen: (l: Loc, newTab: boolean) => void; onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const hits: Hit[] = useMemo(
    () => (q.trim() ? search(vault, q) : recent.filter((p) => vault.files.has(p)).map((path) => ({ kind: 'file' as const, path, score: 0 }))),
    [q, vault, recent],
  );
  useEffect(() => setSel(0), [q]);
  useEffect(() => { list.current?.querySelector('.sel')?.scrollIntoView({ block: 'nearest' }); }, [sel]);

  const go = (h: Hit | undefined, newTab: boolean) => {
    if (!h) return;
    onOpen({ path: h.path, heading: h.heading?.id }, newTab);
    onClose();
  };
  return (
    <div className="overlay nt-search-wrap" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="panel nt-search" role="dialog" aria-label="搜索资料">
        <input
          autoFocus value={q} placeholder="搜索文件名、标题或正文，支持空格分词"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(hits.length - 1, s + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
            else if (e.key === 'Enter') { e.preventDefault(); go(hits[sel], e.ctrlKey || e.metaKey); }
            else if (e.key === 'Escape') onClose();
          }}
        />
        <div className="nt-search-list" ref={list}>
          {!hits.length && <div className="empty">{q.trim() ? '未找到匹配结果' : '暂无最近打开的文件'}</div>}
          {!q.trim() && hits.length > 0 && <div className="nt-search-sec">最近打开</div>}
          {hits.map((h, i) => {
            const doc = vault.docs.get(h.path);
            const name = doc?.title ?? baseName(h.path);
            return (
              <button key={i} className={'nt-hit' + (i === sel ? ' sel' : '')} onMouseEnter={() => setSel(i)} onClick={(e) => go(h, e.ctrlKey || e.metaKey)}>
                <span className={'nt-hit-k ' + h.kind}>{h.kind === 'file' ? '文件' : h.kind === 'heading' ? '标题' : '正文'}</span>
                <span className="nt-hit-main">
                  <b>{h.kind === 'heading' ? h.heading!.text : name}</b>
                  {h.kind !== 'file' && <span className="muted"> · {name}{h.kind === 'text' && h.heading && h.heading.level > 1 ? ` › ${h.heading.text}` : ''}</span>}
                  {h.line && <span className="nt-hit-line">{h.line}</span>}
                </span>
                <span className="nt-hit-path">{h.path}</span>
              </button>
            );
          })}
        </div>
        <div className="nt-search-foot muted small">↑↓ 选择　Enter 打开　Ctrl+Enter 新标签页打开　Esc 关闭</div>
      </div>
    </div>
  );
}
