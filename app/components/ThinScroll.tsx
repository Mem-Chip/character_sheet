/**
 * 细滚动条：内容放不下时右边出现一条 3 像素的滑块（悬停、滚动时显示，可以拖），上下还有内容的那一头淡出。
 *
 * 浏览器自带的滚动条太宽（Windows 上十几像素，还会把窄浮层的内容挤歪），
 * 地图工具条、工具选项这种窄的浮层用这个。外层是一列 flex：给它设 max-height，里面放不下才滚。
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

interface Metrics { top: number; size: number; up: boolean; down: boolean }
const NONE: Metrics = { top: 0, size: 0, up: false, down: false };
const same = (a: Metrics, b: Metrics) => Math.abs(a.top - b.top) < 0.5 && Math.abs(a.size - b.size) < 0.5 && a.up === b.up && a.down === b.down;

export function ThinScroll({ className, bodyClass, style, children }: {
  className?: string; bodyClass?: string; style?: CSSProperties; children: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  const [m, setM] = useState<Metrics>(NONE);
  /** 刚滚过 / 正在拖：滑块亮一会儿 */
  const [active, setActive] = useState(false);
  const fade = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const drag = useRef<{ y: number; top: number } | null>(null);

  const measure = () => {
    const el = body.current;
    if (!el) return;
    const { scrollTop: st, scrollHeight: sh, clientHeight: ch } = el;
    let next = NONE;
    if (sh > ch + 1) {
      const size = Math.max(18, (ch * ch) / sh);
      next = { top: (st / (sh - ch)) * (ch - size), size, up: st > 1, down: st < sh - ch - 1 };
    }
    setM((o) => (same(o, next) ? o : next));
  };
  // 每次渲染后量一次（内容换了，比如切了工具）；尺寸变了也量
  useLayoutEffect(measure);
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    window.addEventListener('resize', measure);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(el);
    for (const c of Array.from(el.children)) ro?.observe(c);
    return () => { ro?.disconnect(); window.removeEventListener('resize', measure); clearTimeout(fade.current); };
  }, []);

  const poke = () => {
    setActive(true);
    clearTimeout(fade.current);
    fade.current = setTimeout(() => setActive(false), 900);
  };

  const onDown = (e: React.PointerEvent) => {
    const el = body.current;
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, top: el.scrollTop };
    setActive(true);
  };
  const onMove = (e: React.PointerEvent) => {
    const el = body.current, d = drag.current;
    if (!el || !d) return;
    const room = el.clientHeight - m.size;
    if (room > 0) el.scrollTop = d.top + ((e.clientY - d.y) * (el.scrollHeight - el.clientHeight)) / room;
  };
  const onUp = () => { drag.current = null; poke(); };

  const cls = ['thin-scroll', className, m.up && 'up', m.down && 'down', active && 'active'].filter(Boolean).join(' ');
  return (
    <div className={cls} style={style}>
      <div ref={body} className={'thin-body' + (bodyClass ? ' ' + bodyClass : '')} onScroll={() => { measure(); poke(); }}>
        {children}
      </div>
      {m.size > 0 && (
        <div
          className="thin-bar" style={{ top: m.top, height: m.size }}
          onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        />
      )}
    </div>
  );
}
