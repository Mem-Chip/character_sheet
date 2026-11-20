/**
 * 行动栏的快捷栏：每个角色钉了哪几个动作（按角色名存在这台浏览器上，换一场遭遇照样在）；还有人物框和行动栏共用的「按几环放」。
 * 动作用 key 记：动作引用（ActItem.ref），用反应打的武器攻击后面加 `#r`。
 */
import { useEffect, useState } from 'react';

const KEY = 'dnd2024-engine:hotpin';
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

/**
 * 升环：在人物框里点一个法术位环阶，行动栏里下一个法术就按这一环放（放完回到默认的最低环）。
 * 人物框和行动栏是两个组件，所以放在这里共用。
 */
export type CastAt = { id: string; L: number } | null;
let castAt: CastAt = null;
const CAST_EV = 'hot-castat';
export function useCastAt(): [CastAt, (v: CastAt) => void] {
  const [v, setV] = useState<CastAt>(castAt);
  useEffect(() => {
    const on = () => setV(castAt);
    window.addEventListener(CAST_EV, on);
    return () => window.removeEventListener(CAST_EV, on);
  }, []);
  return [v, (n) => { castAt = n; window.dispatchEvent(new Event(CAST_EV)); }];
}
