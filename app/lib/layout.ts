/**
 * 战斗页可拖动调整的尺寸：拖拽的小工具 + 存在浏览器里的数值（每台电脑各一份）。
 */
import { useState } from 'react';

/** 按下之后跟着鼠标走：move 拿到的是相对按下那一刻的位移；松开时调 end */
export function dragPointer(e: React.PointerEvent, move: (dx: number, dy: number) => void, end?: () => void): void {
  if (e.button !== 0) return;
  e.preventDefault();
  const sx = e.clientX, sy = e.clientY;
  const onMove = (ev: PointerEvent) => move(ev.clientX - sx, ev.clientY - sy);
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    document.body.classList.remove('dragging-size');
    end?.();
  };
  document.body.classList.add('dragging-size');
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

/** 存在 localStorage 的一个值；set 第二个参数 false = 先不存（拖动中），松手时再存 */
export function useStored<T>(key: string, def: T, ok: (v: unknown) => v is T): [T, (v: T, save?: boolean) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      const j = raw == null ? undefined : JSON.parse(raw);
      return ok(j) ? j : def;
    } catch { return def; }
  });
  return [v, (n, save = true) => {
    setV(n);
    if (save) try { localStorage.setItem(key, JSON.stringify(n)); } catch { /* 存不了就只在这次有效 */ }
  }];
}

export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export const isNums = (n: number) => (v: unknown): v is number[] => Array.isArray(v) && v.length === n && v.every(isNum);
export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
