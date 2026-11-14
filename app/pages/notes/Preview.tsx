/**
 * 链接的悬停预览：鼠标停在站内链接上一会儿，弹出目标的开头（人物卡就是「速览」）或那一节。
 * 鼠标可以移进预览窗里滚动、点里面的链接；移出去就收起。
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { baseName, isImage, previewTokens, type Target, type Vault } from '../../../src/notes';
import { Markdown, type MdCtx } from '../../components/Markdown';
import { fileUrl } from '../../lib/notes';

export interface PreviewAt { t: Target; box: DOMRect }

export function Preview({ at, vault, onOpen, onEnter, onLeave }: {
  at: PreviewAt; vault: Vault;
  onOpen: (t: Target, newTab: boolean) => void; onEnter: () => void; onLeave: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, at.box.left));
    const below = at.box.bottom + 6;
    const top = below + h > window.innerHeight - 8 && at.box.top - h - 6 > 8 ? at.box.top - h - 6 : Math.min(below, window.innerHeight - h - 8);
    setPos({ left, top: Math.max(8, top) });
  }, [at]);

  const doc = vault.docs.get(at.t.path);
  const ctx: MdCtx | null = doc ? { vault, doc, open: onOpen, hover: () => {}, url: fileUrl, idPrefix: 'pv' } : null;
  const img = isImage(at.t.path) ? fileUrl(at.t.path) : null;
  return (
    <div
      ref={ref} className="nt-preview panel" style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: 0 }}
      onMouseEnter={onEnter} onMouseLeave={onLeave}
    >
      <header>
        <b>{doc?.title ?? baseName(at.t.path)}</b>
        {at.t.heading && <span className="muted"> › {at.t.heading.text}</span>}
        <span className="spacer" />
        <button className="btn ghost sm" onClick={(e) => onOpen(at.t, e.ctrlKey || e.metaKey)}>打开</button>
        <button className="btn ghost sm" onClick={() => onOpen(at.t, true)}>新标签</button>
      </header>
      <div className="nt-preview-body nt-doc">
        {ctx ? <Markdown tokens={previewTokens(ctx.doc, at.t.heading)} ctx={ctx} />
          : img ? <img className="nt-img" src={img} alt="" />
            : <div className="muted">{at.t.path}</div>}
      </div>
    </div>
  );
}
