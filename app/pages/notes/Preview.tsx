/**
 * 链接的悬停预览与固定浮窗：
 * - 鼠标停在站内链接上一会儿，弹出目标的开头（人物卡就是「速览」）或那一节；
 * - 鼠标可以移进预览窗里滚动、点里面的链接；移出去就收起；
 * - 预览开着时按 Ctrl → 固定成可拖动的浮窗，可以同时开好几个（照 Term.tsx 的交互）；
 * - 固定窗里的链接同样能悬停、再按 Ctrl 固定新的。
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { baseName, isImage, previewTokens, type Target, type Vault } from '../../../src/notes';
import { Markdown, type MdCtx } from '../../components/Markdown';
import { fileUrl } from '../../lib/notes';

interface Box { left: number; top: number; bottom: number; right: number }
interface HoverWin { id: number; t: Target; at: Box }
interface PinWin { id: number; vaultId: string; t: Target; x: number; y: number; z: number }

let hover: HoverWin | null = null;
let hoverPos: { x: number; y: number } | null = null;
let pins: PinWin[] = [];
let seq = 0;
let zTop = 100;
let showTimer: ReturnType<typeof setTimeout> | undefined;
let hideTimer: ReturnType<typeof setTimeout> | undefined;
let version = 0;
const listeners = new Set<() => void>();
const emit = () => { version++; for (const l of listeners) l(); };

export function hoverNote(t: Target | null, el: HTMLElement | null): void {
  clearTimeout(showTimer);
  if (!t || !el) {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (hover) { hover = null; hoverPos = null; emit(); }
    }, 250);
    return;
  }
  clearTimeout(hideTimer);
  const r = el.getBoundingClientRect();
  const at: Box = { left: r.left, top: r.top, bottom: r.bottom, right: r.right };
  showTimer = setTimeout(() => {
    hover = { id: ++seq, t, at };
    hoverPos = null;
    emit();
  }, 350);
}

export function clearHoverNote(): void {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  if (hover) { hover = null; hoverPos = null; emit(); }
}

function pinHover(vaultId: string): void {
  if (!hover) return;
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  const x = hoverPos?.x ?? Math.max(8, hover.at.left);
  const y = hoverPos?.y ?? Math.max(8, hover.at.bottom + 6);
  const t = hover.t;
  hover = null;
  hoverPos = null;
  pins = [...pins, { id: ++seq, vaultId, t, x, y, z: ++zTop }];
  emit();
}

function closePin(id: number): void {
  pins = pins.filter((p) => p.id !== id);
  emit();
}

export function closeAllPins(): void {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  if (hover || pins.length) { hover = null; hoverPos = null; pins = []; emit(); }
}

function frontPin(id: number): void {
  pins = pins.map((p) => (p.id === id ? { ...p, z: ++zTop } : p));
  emit();
}

function movePin(id: number, x: number, y: number): void {
  pins = pins.map((p) => (p.id === id ? { ...p, x, y } : p));
  emit();
}

export function NotesPreviewLayer({ vault, vaultId, onOpen }: {
  vault: Vault | null;
  vaultId: string | null;
  onOpen: (t: Target, newTab: boolean) => void;
}) {
  useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => version);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Control' && !e.repeat && hover) {
        pinHover(vaultId ?? '');
        return;
      }
      if (e.key === 'Escape') {
        if (hover) { clearHoverNote(); return; }
        if (!pins.length) return;
        const inCombat = !!document.querySelector('.battle, .combat-grid');
        const activeEl = document.activeElement;
        const inNotes = activeEl instanceof Element && !!activeEl.closest('.nt-drawer, .nt-preview, .notes');
        if (!inCombat || inNotes) { pins = []; emit(); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [vaultId]);

  if (!vault) return null;
  const visiblePins = pins.filter((p) => !p.vaultId || !vaultId || p.vaultId === vaultId);

  return (
    <>
      {visiblePins.map((w) => (
        <PreviewWin key={w.id} win={w} pinned vault={vault} onOpen={onOpen} />
      ))}
      {hover && (
        <PreviewWin key={hover.id} win={hover} pinned={false} vault={vault} onOpen={onOpen} />
      )}
    </>
  );
}

function PreviewWin({ win, pinned, vault, onOpen }: {
  win: HoverWin | PinWin;
  pinned: boolean;
  vault: Vault;
  onOpen: (t: Target, newTab: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const pin = pinned ? (win as PinWin) : null;
  const hov = pinned ? null : (win as HoverWin);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(pin ? { x: pin.x, y: pin.y } : null);

  useLayoutEffect(() => {
    if (pin) { setPos({ x: pin.x, y: pin.y }); return; }
    const el = ref.current;
    if (!el || !hov) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    const x = Math.max(8, Math.min(window.innerWidth - w - 8, hov.at.left));
    const below = hov.at.bottom + 6;
    const y = Math.max(8, below + h > window.innerHeight - 8 && hov.at.top - h - 6 > 8 ? hov.at.top - h - 6 : Math.min(below, window.innerHeight - h - 8));
    setPos({ x, y });
    hoverPos = { x, y };
  }, [pin?.x, pin?.y, hov]);

  const drag = (e: React.PointerEvent) => {
    if (!pin || !pos) return;
    const sx = e.clientX - pos.x, sy = e.clientY - pos.y;
    const onMove = (ev: PointerEvent) => {
      const x = Math.max(0, Math.min(window.innerWidth - 80, ev.clientX - sx));
      const y = Math.max(0, Math.min(window.innerHeight - 40, ev.clientY - sy));
      movePin(pin.id, x, y);
    };
    const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const doc = vault.docs.get(win.t.path);
  const openHere = (t: Target, newTab: boolean) => { clearHoverNote(); onOpen(t, newTab); };
  const ctx: MdCtx | null = doc ? { vault, doc, open: openHere, hover: hoverNote, url: fileUrl, idPrefix: 'pv' + win.id } : null;
  const img = isImage(win.t.path) ? fileUrl(win.t.path) : null;

  return (
    <div
      ref={ref}
      tabIndex={pinned ? -1 : undefined}
      className={'nt-preview panel' + (pinned ? ' pinned' : '')}
      style={{
        left: pos ? pos.x : -9999,
        top: pos ? pos.y : 0,
        zIndex: pin ? pin.z : 10000,
      }}
      onMouseDown={pin ? () => frontPin(pin.id) : undefined}
      onMouseEnter={!pinned ? () => clearTimeout(hideTimer) : undefined}
      onMouseLeave={!pinned ? () => hoverNote(null, null) : undefined}
      role={pinned ? 'dialog' : 'tooltip'}
    >
      <header onPointerDown={drag} style={{ cursor: pinned ? 'move' : undefined }}>
        <b>{doc?.title ?? baseName(win.t.path)}</b>
        {win.t.heading && <span className="muted"> › {win.t.heading.text}</span>}
        <span className="spacer" />
        {!pinned && <span className="tiny faint">Ctrl 固定</span>}
        <button className="btn ghost sm" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => openHere(win.t, e.ctrlKey || e.metaKey)}>打开</button>
        <button className="btn ghost sm" onPointerDown={(e) => e.stopPropagation()} onClick={() => openHere(win.t, true)}>新标签</button>
        {pin && <button className="btn ghost sm" onPointerDown={(e) => e.stopPropagation()} onClick={() => closePin(pin.id)} aria-label="关闭">×</button>}
      </header>
      <div className="nt-preview-body nt-doc">
        {ctx ? <Markdown tokens={previewTokens(ctx.doc, win.t.heading, win.t.term)} ctx={ctx} />
          : img ? <img className="nt-img" src={img} alt="" />
            : <div className="muted">{win.t.path}</div>}
      </div>
    </div>
  );
}
