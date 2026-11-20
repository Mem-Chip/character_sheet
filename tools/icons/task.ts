/**
 * 给动作栏配图标的外包任务：列出要配图标的条目，写到 datafy/icons/。
 * 图标来自 game-icons.net（npm 包 @iconify-json/game-icons，CC BY 3.0），答案是「条目 → 图标名」。
 *
 *   npx tsx tools/icons/task.ts      # 重新生成 datafy/icons/parts/*.tsv 和 names.txt
 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';

const OUT = 'datafy/icons';
const D5 = 'data/5etools/data';
const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
mkdirSync(`${OUT}/parts`, { recursive: true });
mkdirSync(`${OUT}/answers`, { recursive: true });

// 全部图标名（带别名），一行一个
const pack = read('node_modules/@iconify-json/game-icons/icons.json');
writeFileSync(`${OUT}/names.txt`, [...Object.keys(pack.icons), ...Object.keys(pack.aliases ?? {})].sort().join('\n') + '\n');

const SCHOOL: Record<string, string> = { A: '防护', C: '咒法', D: '预言', E: '惑控', V: '塑能', I: '幻术', N: '死灵', T: '变化' };
const clean = (s: string) => s.replace(/\{@\w+ ([^}|]*)[^}]*\}/g, '$1').replace(/\s+/g, ' ');
const firstText = (entries: unknown[]): string => {
  for (const e of entries ?? []) if (typeof e === 'string') return clean(e).slice(0, 90);
  return '';
};
const tsv = (rows: string[][]) => rows.map((r) => r.map((c) => c.replace(/[\t\n]/g, ' ')).join('\t')).join('\n') + '\n';
const parts: Record<string, string[][]> = {};
const add = (part: string, row: string[]) => (parts[part] ??= [['id', '中文名', '英文名', '说明']]).push(row);

// 法术：0～5 环，所有书（同名的只要一条，2024 的优先）
const seen = new Set<string>();
const files = ['spells-xphb.json', ...readdirSync(`${D5}/spells`).filter((f) => /^spells-.*\.json$/.test(f) && f !== 'spells-xphb.json')];
for (const f of files) {
  for (const s of read(`${D5}/spells/${f}`).spell ?? []) {
    if (s.level > 5 || seen.has(s.name)) continue;
    seen.add(s.name);
    const info = [
      s.level ? `${s.level}环` : '戏法', SCHOOL[s.school] ?? s.school,
      s.damageInflict?.length ? '伤害:' + s.damageInflict.join('/') : '',
      s.conditionInflict?.length ? '状态:' + s.conditionInflict.join('/') : '',
      s.spellAttack?.length ? '攻击检定' : '', s.savingThrow?.length ? '豁免:' + s.savingThrow.join('/') : '',
      firstText(s.entries),
    ].filter(Boolean).join(' · ');
    const part = s.level <= 1 ? `spells-${s.level}` : `spells-${s.level}`;
    add(part, [`spell:${s.name}`, s.name, s.ENG_name ?? '', info]);
  }
}

// 武器：2024 的 38 种基础武器（魔法武器、怪物的同名攻击按名字里的武器名找）
for (const w of read(`${D5}/items-base.json`).baseitem ?? []) {
  if (w.source !== 'XPHB' || !w.weapon) continue;
  add('weapons', [`weapon:${w.name}`, w.name, w.ENG_name ?? '', `${w.weaponCategory === 'martial' ? '军用' : '简易'}${w.type?.startsWith('R') ? '远程' : '近战'}武器`]);
}
// 怪物常见的天生攻击、徒手
for (const [cn, en] of [
  ['徒手打击', 'Unarmed Strike'], ['啮咬', 'Bite'], ['爪击', 'Claw'], ['撞击', 'Slam'], ['冲撞', 'Ram / Gore'], ['角刺', 'Horn'],
  ['尾击', 'Tail'], ['蛰刺', 'Sting'], ['触手', 'Tentacle'], ['拍击', 'Wing / Buffet'], ['践踏', 'Hooves / Stomp'], ['喙击', 'Beak'],
  ['獠牙', 'Tusk'], ['拳击', 'Fist'], ['吐息', 'Breath Weapon'], ['魔法射线', 'Ray'], ['投掷岩石', 'Rock'], ['蛛网', 'Web'],
] as const) add('weapons', [`natural:${cn}`, cn, en, '怪物 / 徒手攻击（按名字里含这个词来匹配）']);

// 通用动作（data/rules-2024.json 里的）
const rules = read('data/rules-2024.json');
for (const k of Object.keys(rules.entries)) {
  const m = /^XPHB:action:(.+)$/.exec(k);
  if (m) add('general', [`action:${m[1]}`, m[1], '', '通用动作']);
}
add('general', ['action:借机攻击', '借机攻击', 'Opportunity Attack', '通用动作（反应）']);

// 兜底：学派、伤害类型、职业、种类
for (const [c, n] of Object.entries(SCHOOL)) add('fallback', [`school:${n}`, n + '系', '', '这个学派的法术没有单独图标时用']);
for (const d of ['强酸', '钝击', '冷冻', '火焰', '力场', '闪电', '黯蚀', '穿刺', '毒素', '心灵', '光耀', '挥砍', '雷鸣'])
  add('fallback', [`damage:${d}`, d + '伤害', '', '法术 / 能力造成这种伤害、又没有单独图标时用']);
for (const c of ['野蛮人', '吟游诗人', '牧师', '德鲁伊', '战士', '武僧', '圣武士', '游侠', '游荡者', '术士', '魔契师', '法师', '奇械师'])
  add('fallback', [`class:${c}`, c, '', '这个职业的特性没有单独图标时用']);
for (const [k, t] of [
  ['group:法术', '法术（什么都对不上时）'], ['group:特性', '特性（什么都对不上时）'], ['group:物品', '物品（什么都对不上时）'], ['group:武器', '武器攻击（什么都对不上时）'],
  ['item:药水', '药水'], ['item:卷轴', '法术卷轴'], ['item:魔杖', '魔杖'], ['item:法杖', '法杖'], ['item:权杖', '权杖'], ['item:戒指', '戒指'], ['item:奇物', '奇物'],
  ['roll:检定', '属性检定'], ['roll:豁免', '豁免检定'], ['roll:先攻', '先攻'],
]) add('fallback', [k, k.split(':')[1], '', t]);

// 职业 / 子职特性里有动作的（手写 + AI），每条按条目键
const featNames = new Map<string, string>();
for (const f of readdirSync(`${D5}/class`).filter((x) => x.startsWith('class-'))) {
  const j = read(`${D5}/class/${f}`);
  for (const x of [...(j.classFeature ?? []), ...(j.subclassFeature ?? [])]) if (x.ENG_name) featNames.set(`${x.className}:${x.name}`, x.ENG_name);
}
const feats = new Map<string, string[]>();
for (const f of ['data/dyn/features.json', 'data/dyn/ai/features.json', 'data/dyn/ai/books.json']) {
  if (!existsSync(f)) continue;
  const j = read(f);
  for (const [k, v] of Object.entries<{ name?: string; actions?: { id: string; name: string; trigger?: unknown }[] }>(j.entries ?? j)) {
    if (!v?.actions?.length || /:(spell|item|action|condition):/.test(k) || /^XMM:/.test(k)) continue;
    const segs = k.split(':');
    // 两段的是种族 / 专长（XPHB:龙裔、XPHB:警觉），归到 features-misc
    const cls = segs.length < 3 ? '' : segs[1];
    const name = v.name ?? segs[segs.length < 3 ? 1 : 2];
    const acts = v.actions.filter((a) => !a.trigger).map((a) => a.name);
    if (!acts.length || feats.has(k)) continue;
    feats.set(k, acts);
    const part = !cls ? 'features-misc' : /野蛮人|战士|武僧|游荡者|游侠/.test(cls) ? 'features-martial' : /圣武士|牧师|德鲁伊|吟游诗人/.test(cls) ? 'features-divine' : 'features-arcane';
    // 种族 / 专长里一条带好几个不相干的动作（阿斯莫：治愈之手、天堂飞翼……）：每个动作单独配（id 带 #动作id）
    const own = v.actions.filter((a) => !a.trigger);
    if (!cls && own.length > 1) for (const a of own) add(part, [`feature:${k}#${a.id}`, a.name, '', `${name}（种族 / 专长）的一个动作`]);
    else add(part, [`feature:${k}`, name, featNames.get(`${cls}:${name}`) ?? '', `${cls || '种族 / 专长'} · 动作：${acts.join('、')}`]);
  }
}

for (const [p, rows] of Object.entries(parts)) writeFileSync(`${OUT}/parts/${p}.tsv`, tsv(rows));
console.log(Object.entries(parts).map(([p, r]) => `${p} ${r.length - 1}`).join('\n'));
