/**
 * 动作栏的图标：一个动作（ActItem）该画哪个图标、上什么颜色。
 * 图标表是 tools/icons/build.ts 打包的 app/generated/icons.json（game-icons.net，CC BY 3.0），第一次用时才加载。
 *
 * 找图标的顺序：这一条自己的 → 同类的兜底（伤害类型 / 学派 / 职业 / 物品种类）→ 种类的默认图。
 * 颜色：有伤害类型的按伤害类型（火焰橙、冷冻青……），没有的按种类。
 */
import { useEffect, useState } from 'react';
// ?url：当成静态文件发布、运行时再取，不进主包，也不让类型检查去推几百 KB 的 JSON
import iconsUrl from '../generated/icons.json?url';

interface IconData { ids: Record<string, string>; dmg: Record<string, string>; icons: Record<string, [number, string]> }
let data: IconData | null = null;
let loading: Promise<void> | null = null;
const EV = 'icons-loaded';

function load(): void {
  loading ??= fetch(iconsUrl).then((r) => r.json()).then((j: IconData) => {
    data = j;
    window.dispatchEvent(new Event(EV));
  }).catch(() => { /* 加载不了就没有图标，按钮照样能用 */ });
}

/** 组件里用：图标表加载好了会重画 */
export function useIconData(): IconData | null {
  const [v, setV] = useState(data);
  useEffect(() => {
    if (data) return;
    load();
    const on = () => setV(data);
    window.addEventListener(EV, on);
    return () => window.removeEventListener(EV, on);
  }, []);
  return v;
}

/** 种类：决定格子边框的颜色和最后的兜底图 */
export type IconKind = 'weapon' | 'spell' | 'feature' | 'item' | 'general' | 'roll';

/** 伤害类型 → 颜色的类名 */
const DMG_CLASS: Record<string, string> = {
  强酸: 'acid', 钝击: 'phys', 冷冻: 'cold', 火焰: 'fire', 力场: 'force', 闪电: 'lightning', 黯蚀: 'necrotic',
  穿刺: 'phys', 毒素: 'poison', 心灵: 'psychic', 光耀: 'radiant', 挥砍: 'phys', 雷鸣: 'thunder', 治疗: 'heal',
};

const WEAPON_NAMES = ['战斧', '吹箭筒', '短棒', '匕首', '飞镖', '链枷', '长柄刀', '巨斧', '巨棒', '巨剑', '长戟', '手弩', '手斧', '重弩', '标枪', '骑枪',
  '轻弩', '轻锤', '长弓', '长剑', '硬头锤', '巨锤', '钉头锤', '滑膛枪', '长矛', '手枪', '长棍', '刺剑', '弯刀', '短弓', '短剑', '镰刀', '投石索', '矛', '三叉戟', '战镐', '战锤', '鞭子']
  .sort((a, b) => b.length - a.length);   // 长的先配：「长矛」先于「矛」、「巨剑」先于「剑」
const NATURAL = ['徒手打击', '啮咬', '爪击', '撞击', '冲撞', '角刺', '尾击', '蛰刺', '触手', '拍击', '践踏', '喙击', '獠牙', '拳击', '吐息', '魔法射线', '投掷岩石', '蛛网'];
/** 怪物数据块里的同义说法 → 上面那一组 */
const NATURAL_ALIAS: [RegExp, string][] = [
  [/咬/, '啮咬'], [/爪/, '爪击'], [/撞|猛击/, '撞击'], [/角|顶/, '角刺'], [/尾/, '尾击'], [/蛰|螫|刺针/, '蛰刺'], [/触手|触须/, '触手'],
  [/翼|拍/, '拍击'], [/蹄|践|踩/, '践踏'], [/喙|啄/, '喙击'], [/獠牙/, '獠牙'], [/拳|徒手/, '徒手打击'], [/吐息|喷吐/, '吐息'], [/射线/, '魔法射线'], [/岩石|巨石/, '投掷岩石'], [/网/, '蛛网'],
];
const ITEM_KIND: [RegExp, string][] = [[/药水|药剂|油/, '药水'], [/卷轴/, '卷轴'], [/魔杖/, '魔杖'], [/法杖/, '法杖'], [/权杖/, '权杖'], [/戒指|指环/, '戒指']];

export interface IconPick { name: string | null; kind: IconKind; tone: string }

/**
 * ref：ActItem.ref（`<条目键>#<动作id>`、`weapon:<id>`、`manual:<法术名>`）；name：显示名；dmgType：武器的伤害类型。
 */
export function pickIcon(d: IconData | null, p: { ref: string; name: string; group: string; dmgType?: string }): IconPick {
  const ids = d?.ids ?? {};
  const first = (...c: (string | undefined)[]) => { for (const x of c) if (x && ids[x]) return ids[x]; return null; };
  const key = p.ref.split('#')[0].split('~')[0];
  const spellName = p.ref.startsWith('manual:') ? p.ref.slice(7) : /:spell:/.test(key) ? key.slice(key.indexOf(':spell:') + 7) : null;
  const toneOf = (dt: string | undefined, kind: IconKind) => (dt && DMG_CLASS[dt]) || kind;

  if (spellName) {
    const dt = d?.dmg[spellName];
    return { name: first(`spell:${spellName}`, dt && `damage:${dt}`, 'group:法术'), kind: 'spell', tone: toneOf(dt, 'spell') };
  }
  if (p.ref.startsWith('weapon:')) {
    const w = WEAPON_NAMES.find((x) => p.name.includes(x));
    const n = NATURAL.find((x) => p.name.includes(x)) ?? NATURAL_ALIAS.find(([re]) => re.test(p.name))?.[1];
    return { name: first(w && `weapon:${w}`, n && `natural:${n}`, 'group:武器'), kind: 'weapon', tone: toneOf(p.dmgType, 'weapon') };
  }
  const m = /^[^:]+:action:(.+)$/.exec(key);
  if (m) return { name: first(`action:${m[1]}`, `action:${p.name}`), kind: 'general', tone: 'general' };
  if (/:item:/.test(key) || p.group === '物品') {
    const k = ITEM_KIND.find(([re]) => re.test(p.name))?.[1] ?? '奇物';
    return { name: first(`item:${k}`, 'group:物品'), kind: 'item', tone: 'item' };
  }
  // 特性（职业、子职、专长、怪物的特殊动作）
  const cls = key.split(':')[1];
  const n = NATURAL_ALIAS.find(([re]) => re.test(p.name))?.[1];
  return { name: first(`feature:${p.ref}`, `feature:${key}`, n && `natural:${n}`, cls && `class:${cls}`, 'group:特性'), kind: 'feature', tone: 'feature' };
}
