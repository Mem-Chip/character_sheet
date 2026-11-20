/**
 * 把图标外包的答案打包成站点用的一个文件：app/generated/icons.json（界面按需加载，不进主包）。
 *   - ids：条目 id → 图标名（spell:火球术、weapon:长剑、action:疾走、feature:<键>、school:塑能、damage:火焰……）
 *     6 环以上、没配到的法术在这里补上兜底：按伤害类型，再按学派。
 *   - dmg：法术名 → 主要伤害类型（中文），界面按它给图标上色。
 *   - icons：图标名 → [宽, SVG 内容]。只放用到的；game-icons 的是 512×512 的 path，手画的写在 data/icons-hand.json。
 *
 *   npx tsx tools/icons/build.ts
 * 图标来自 game-icons.net（Lorc、Delapouite 等作者），CC BY 3.0；出处写在战斗页的行动栏和关于页。
 */
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';

const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const pack = read('node_modules/@iconify-json/game-icons/icons.json') as { icons: Record<string, { body: string }>; aliases?: Record<string, { parent: string }>; width: number };
const hand: Record<string, { body: string; width?: number }> = existsSync('data/icons-hand.json') ? read('data/icons-hand.json') : {};

const ids: Record<string, string> = {};
const drawLater: string[] = [];
for (const f of readdirSync('datafy/icons/answers').filter((x) => x.endsWith('.json'))) {
  for (const [id, v] of Object.entries<unknown>(read(`datafy/icons/answers/${f}`))) {
    if (typeof v === 'string') ids[id] = v;
    else if (hand[id]) ids[id] = 'hand:' + id;   // 要手画的：手画好了就用手画的
    else drawLater.push(id);
  }
}

// 法术的兜底和伤害类型（所有书、所有环）
const DMG: Record<string, string> = {
  acid: '强酸', bludgeoning: '钝击', cold: '冷冻', fire: '火焰', force: '力场', lightning: '闪电', necrotic: '黯蚀',
  piercing: '穿刺', poison: '毒素', psychic: '心灵', radiant: '光耀', slashing: '挥砍', thunder: '雷鸣',
};
const SCHOOL: Record<string, string> = { A: '防护', C: '咒法', D: '预言', E: '惑控', V: '塑能', I: '幻术', N: '死灵', T: '变化' };
const dmg: Record<string, string> = {};
const D5 = 'data/5etools/data/spells';
for (const f of readdirSync(D5).filter((x) => /^spells-.*\.json$/.test(x))) {
  for (const s of read(`${D5}/${f}`).spell ?? []) {
    const d = s.damageInflict?.[0] ? DMG[s.damageInflict[0]] : undefined;
    if (d && !dmg[s.name]) dmg[s.name] = d;
    if (s.heal || /恢复.{0,6}生命值/.test(JSON.stringify(s.entries ?? '').slice(0, 400))) dmg[s.name] ??= '治疗';
    const id = `spell:${s.name}`;
    if (ids[id]) continue;
    const fb = (d && ids[`damage:${d}`]) || ids[`school:${SCHOOL[s.school]}`];
    if (fb) ids[id] = fb;
  }
}

const icons: Record<string, [number, string]> = {};
const missing: string[] = [];
for (const [id, name] of Object.entries(ids)) {
  if (icons[name]) continue;
  if (name.startsWith('hand:')) { const h = hand[name.slice(5)]; icons[name] = [h.width ?? 24, h.body]; continue; }
  const real = pack.icons[name] ? name : pack.aliases?.[name]?.parent;
  if (!real || !pack.icons[real]) { missing.push(`${id} → ${name}`); delete ids[id]; continue; }
  icons[name] = [pack.width, pack.icons[real].body.replace(/ fill="currentColor"/g, '')];
}

mkdirSync('app/generated', { recursive: true });
const out = JSON.stringify({ ids, dmg, icons });
writeFileSync('app/generated/icons.json', out);
console.log(`条目 ${Object.keys(ids).length}，图标 ${Object.keys(icons).length}，${(out.length / 1024).toFixed(0)} KB`);
if (drawLater.length) console.log(`还要手画 ${drawLater.length} 个（先用兜底）：${drawLater.join('、')}`);
if (missing.length) console.log(`✗ 图标名不存在：\n  ${missing.join('\n  ')}`);
