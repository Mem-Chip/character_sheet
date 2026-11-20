/**
 * 行动栏的快捷栏：每个角色钉了哪几个动作（按角色名存在这台浏览器上，换一场遭遇照样在），和快捷栏收没收起。
 * 动作用 key 记：动作引用（ActItem.ref），用反应打的武器攻击后面加 `#r`。
 */
import { useEffect, useState } from 'react';

const KEY = 'dnd2024-engine:hotpin';
const OPEN_KEY = 'dnd2024-engine:hotpin-open';
const EV = 'hotpin';

function load(): Record<string, string[]> {
  try { return JSON.parse(localStorage.getItem(KEY) || '{}') as Record<string, string[]>; } catch { return {}; }
}

export function pinsOf(who: string): string[] {
  return load()[who] ?? [];
}

/** 钉上 / 拿掉（钉上的排在最后） */
export function togglePin(who: string, key: string): void {
  const all = load();
  const cur = all[who] ?? [];
  all[who] = cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key];
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* 存不了就只在这次有效 */ }
  window.dispatchEvent(new Event(EV));
}

/** 组件里用：钉的东西变了会重画 */
export function usePins(who: string): string[] {
  const [v, setV] = useState(() => pinsOf(who));
  useEffect(() => {
    setV(pinsOf(who));
    const on = () => setV(pinsOf(who));
    window.addEventListener(EV, on);
    return () => window.removeEventListener(EV, on);
  }, [who]);
  return v;
}

/** 快捷栏展开着没有（所有角色共用一个开关） */
export function useQuickOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(OPEN_KEY) !== '0'; } catch { return true; } });
  return [open, (o) => { setOpen(o); try { localStorage.setItem(OPEN_KEY, o ? '1' : '0'); } catch { /* 无所谓 */ } }];
}
