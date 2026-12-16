/**
 * 指令框里的斜杠指令：把一行字解析成要做的事（不发命令，发命令在 Log.tsx 的 CommandBox）。
 * 都是纯函数，方便测试。缩写都不分大小写：
 *   伤害类型 f / fi / fire / 火焰；属性 dex / 敏捷 / 敏；技能 perc / perception / 察觉。
 */
import { ABILS, ABIL_CN, type Ability } from '../../src/expr';
import { SKILL_DEFS } from '../../src/combat/effects';

/** 伤害类型缩写 → 引擎用的名字（必要时 normType 再归一，比如「暗蚀」） */
const DAMAGE: Array<[cn: string, one: string, two: string, en: string]> = [
  ['钝击', 'b', 'bl', 'bludgeoning'],
  ['穿刺', 'p', 'pi', 'piercing'],
  ['挥砍', 's', 'sl', 'slashing'],
  ['力场', 'k', 'fo', 'force'],
  ['光耀', 'r', 'ra', 'radiant'],
  ['暗蚀', 'n', 'ne', 'necrotic'],
  ['心灵', 'y', 'ps', 'psychic'],
  ['强酸', 'a', 'ac', 'acid'],
  ['火焰', 'f', 'fi', 'fire'],
  ['毒素', 'x', 'po', 'poison'],
  ['闪电', 'l', 'li', 'lightning'],
  ['雷鸣', 't', 'th', 'thunder'],
  ['寒冷', 'c', 'co', 'cold'],
];
const DAMAGE_ALIAS: Record<string, string> = (() => {
  const m: Record<string, string> = { 黯蚀: '暗蚀', 死灵: '暗蚀', 斩击: '挥砍' };
  for (const [cn, one, two, en] of DAMAGE) { m[cn] = cn; m[one] = cn; m[two] = cn; m[en] = cn; }
  return m;
})();

/** 伤害类型：认不出返回 null */
export function damageType(word: string): string | null {
  return DAMAGE_ALIAS[word.trim().toLowerCase()] ?? DAMAGE_ALIAS[word.trim()] ?? null;
}

const ABIL_ALIAS: Record<string, Ability> = (() => {
  const m: Record<string, Ability> = {};
  const en: Record<Ability, string> = { str: 'strength', dex: 'dexterity', con: 'constitution', int: 'intelligence', wis: 'wisdom', cha: 'charisma' };
  for (const a of ABILS) { m[a] = a; m[en[a]] = a; m[ABIL_CN[a]] = a; m[ABIL_CN[a][0]] = a; }
  return m;
})();

export function ability(word: string): Ability | null {
  return ABIL_ALIAS[word.trim().toLowerCase()] ?? ABIL_ALIAS[word.trim()] ?? null;
}

/** 技能：中文名、英文全名、英文前缀（至少 3 个字母、只对上一个）；prc / soh 这种常见缩写也认 */
export function skill(word: string): { cn: string; ability: Ability } | { error: string } | null {
  const w = word.trim().toLowerCase().replace(/[\s_]/g, '-');
  const byCn = SKILL_DEFS.find((d) => d[1] === word.trim() || (word.trim() === '求生' && d[0] === 'survival') || (word.trim() === '特技' && d[0] === 'acrobatics'));
  if (byCn) return { cn: byCn[1], ability: byCn[2] };
  const extra: Record<string, string> = { prc: 'perception', soh: 'sleight-of-hand', ah: 'animal-handling', sleight: 'sleight-of-hand', animal: 'animal-handling' };
  const en = extra[w] ?? w;
  const exact = SKILL_DEFS.find((d) => d[0] === en);
  if (exact) return { cn: exact[1], ability: exact[2] };
  if (en.length < 3) return null;
  const hits = SKILL_DEFS.filter((d) => d[0].startsWith(en));
  if (hits.length === 1) return { cn: hits[0][1], ability: hits[0][2] };
  if (hits.length > 1) return { error: `「${word}」匹配到多个技能：${hits.map((d) => `${d[1]}（${d[0]}）`).join('、')}，请输入更多字母。` };
  return null;
}

export type Parsed =
  | { kind: 'save'; ability: Ability; dc: number; damage?: { dice: string; type: string }; half: boolean; note?: string }
  | { kind: 'check'; ability: Ability; skill?: string; dc?: number; note?: string }
  | { kind: 'next' }
  | { kind: 'undo'; n: number }
  | { kind: 'rollbackTo'; to: number }
  | { kind: 'help' }
  | { kind: 'mod'; stat: ModStat; n: number; ability?: Ability; skill?: string; set?: boolean }
  | { kind: 'error'; message: string };

const DICE = /^\d*d?\d+([+-]\d*d?\d+)*$/i;

/** 解析 /save /check /next /undo /h；别的指令返回 null（交给原来的 /r /match …） */
export function parseCommand(text: string): Parsed | null {
  const m = text.trim().match(/^\/(\S+)(?:\s+([\s\S]*))?$/);
  if (!m) return null;
  const cmd = m[1].toLowerCase();
  const args = (m[2] ?? '').trim().split(/\s+/).filter(Boolean);
  const err = (message: string): Parsed => ({ kind: 'error', message });
  switch (cmd) {
    case 'h': case 'help': case '?': return { kind: 'help' };
    case 'next': case 'n': return { kind: 'next' };
    case 'undo': {
      if (args[0] && /^#\d+$/.test(args[0])) {
        const to = Number(args[0].slice(1));
        if (!Number.isInteger(to) || to < 0) return err('格式：/undo #12（回滚到第 12 笔日志之后，#0 为起点）。');
        return { kind: 'rollbackTo', to };
      }
      const n = args[0] ? Number(args[0]) : 1;
      if (!Number.isInteger(n) || n < 1 || n > 20) return err('格式：/undo 或 /undo 3（撤销最近 1–20 步）· /undo #12（回滚到第 12 笔）。');
      return { kind: 'undo', n };
    }
    case 'save': {
      const usage = '格式：/save dex 15 [说明] · 带伤害：/save dex 15 8d6 f h [说明]（h 表示豁免成功减半，省略则不受伤害）。';
      const a = args[0] ? ability(args[0]) : null;
      if (!a) return err(args[0] ? `无效属性「${args[0]}」（可选：str/dex/con/int/wis/cha）。${usage}` : usage);
      const dc = Number(args[1]);
      if (!Number.isInteger(dc) || dc < 1 || dc > 40) return err(`请指定 DC（1–40），例如：/save ${args[0]} 15。`);
      const rest = args.slice(2);
      if (!rest.length) return { kind: 'save', ability: a, dc, half: false };
      if (/^(h|half|半|减半)$/i.test(rest[0]) && rest.length === 1) {
        return err('已指定 h（减半），请补充伤害表达式，例如：/save dex 15 8d6 f h。');
      }
      // rest[0] 是伤害表达式（如 8d6 / 3d8+2）时按伤害解析，否则整段作为豁免说明
      if (DICE.test(rest[0])) {
        const dice = rest[0];
        let idx = 1;
        let type = '钝击';
        let half = false;
        if (rest[idx] && /^(h|half|半|减半)$/i.test(rest[idx])) {
          half = true;
          idx++;
        } else if (rest[idx]) {
          const t = damageType(rest[idx]);
          if (t) {
            type = t;
            idx++;
            if (rest[idx] && /^(h|half|半|减半)$/i.test(rest[idx])) { half = true; idx++; }
          } else if (rest.length === 2 || (rest.length === 3 && /^(h|half|半|减半)$/i.test(rest[2]))) {
            return err(`未知伤害类型「${rest[idx]}」，输入 /h 查看可用缩写。`);
          }
        }
        const note = rest.slice(idx).join(' ').trim().slice(0, 60);
        return { kind: 'save', ability: a, dc, damage: { dice, type }, half, ...(note ? { note } : {}) };
      }
      const note = rest.join(' ').trim().slice(0, 60);
      return { kind: 'save', ability: a, dc, half: false, ...(note ? { note } : {}) };
    }
    case 'check': case 'c': {
      const usage = '格式：/check perc [DC] [说明] · /check str 15 撞门（DC 和说明均可选）。';
      if (!args[0]) return err(usage);
      let dc: number | undefined;
      let noteStart = 1;
      if (args[1] != null && /^\d+$/.test(args[1])) {
        const n = Number(args[1]);
        if (!Number.isInteger(n) || n < 1 || n > 40) return err(`无效的 DC 值「${args[1]}」（范围 1–40）。`);
        dc = n;
        noteStart = 2;
      }
      const note = args.slice(noteStart).join(' ').trim().slice(0, 60);
      // 属性名优先（int = 智力，不是 intimidation）
      const a = ability(args[0]);
      if (a) return { kind: 'check', ability: a, ...(dc !== undefined ? { dc } : {}), ...(note ? { note } : {}) };
      const s = skill(args[0]);
      if (!s) return err(`未知的属性或技能「${args[0]}」。${usage}`);
      if ('error' in s) return err(s.error);
      return { kind: 'check', ability: s.ability, skill: s.cn, ...(dc !== undefined ? { dc } : {}), ...(note ? { note } : {}) };
    }
    case 'mod': {
      const usage = '格式：/mod ac -2 · /mod speed 10 · /mod hp 5 · /mod str =19（覆写属性）· /mod con +2 · /mod atk 1 · /mod save dex 2 · /mod check perc 1 · /mod dc 2';
      if (!args[0]) return err(usage);
      const abDirect = ability(args[0]);
      if (abDirect) {
        const raw = String(args[1] ?? '').trim();
        const isSet = raw.startsWith('=');
        const n = Number((isSet ? raw.slice(1) : raw).replace(/^＋/, '+'));
        if (args.length !== 2 || !Number.isInteger(n)) {
          return err(`格式：/mod ${args[0]} =19（设为指定属性值 1–30）或 /mod ${args[0]} +2（临时加减）。`);
        }
        if (isSet && (n < 1 || n > 30)) return err('属性值需在 1–30 之间，例如：/mod str =19。');
        if (!isSet && n === 0) return err(`请输入非零整数，例如：/mod ${args[0]} +2 或 /mod ${args[0]} -2。`);
        return { kind: 'mod', stat: 'abilityScore', ability: abDirect, n, ...(isSet ? { set: true } : {}) };
      }
      const stat = MOD_STATS[args[0].toLowerCase()];
      if (!stat) return err(`不支持调整「${args[0]}」。${usage}`);
      // 豁免 / 检定可以指定属性（检定还可以是技能）：/mod save dex 2 · /mod check str 1 · /mod check perc 1；不写 = 全部
      let ab: Ability | undefined;
      let sk: string | undefined;
      let rest = args.slice(1);
      if ((stat === 'save' || stat === 'check') && rest.length > 1) {
        const a = ability(rest[0]);
        if (a) ab = a;
        else if (stat === 'check') {
          const s = skill(rest[0]);
          if (!s) return err(`未知的属性或技能「${rest[0]}」。`);
          if ('error' in s) return err(s.error);
          sk = s.cn;
          ab = s.ability;
        } else return err(`无效属性「${rest[0]}」（可选：str/dex/con/int/wis/cha）。`);
        rest = rest.slice(1);
      }
      const n = Number(String(rest[0] ?? '').replace(/^＋/, '+'));
      if (!Number.isInteger(n) || n === 0 || rest.length > 1) return err(`请输入非零整数，例如：/mod ${args[0]} 2 或 /mod ${args[0]} -2。`);
      return { kind: 'mod', stat, n, ...(ab ? { ability: ab } : {}), ...(sk ? { skill: sk } : {}) };
    }
    default: return null;
  }
}

export type ModStat = 'ac' | 'speed' | 'hpMax' | 'spellDc' | 'attack' | 'save' | 'check' | 'd20' | 'abilityScore';
/** /mod 能改的东西（写法 → 改哪个） */
const MOD_STATS: Record<string, ModStat> = {
  ac: 'ac', 护甲: 'ac',
  speed: 'speed', spd: 'speed', 速度: 'speed',
  hp: 'hpMax', hpmax: 'hpMax', maxhp: 'hpMax', 生命: 'hpMax', 生命上限: 'hpMax',
  dc: 'spellDc', spelldc: 'spellDc',
  atk: 'attack', attack: 'attack', 攻击: 'attack',
  save: 'save', 豁免: 'save',
  check: 'check', 检定: 'check',
  d20: 'd20',
};
export const MOD_CN: Record<ModStat, string> = { ac: 'AC', speed: '速度', hpMax: '生命值上限', spellDc: '法术 DC', attack: '攻击检定', save: '豁免', check: '属性检定', d20: '所有 d20', abilityScore: '属性值' };

/** /mod → 一个手动结束的现场效应（静态修正或检定加值） */
export function modTemplate(
  stat: ModStat,
  n: number,
  only: { ability?: Ability; skill?: string; set?: boolean } = {},
): {
  name: string;
  duration: { manual: true };
  statics?: Array<{ kind: 'ac' | 'speed' | 'hpMax' | 'spellDc'; bonus: number } | { kind: 'abilityScore'; ability: Ability; set?: number; bonus?: number }>;
  rollMods?: Array<{ on: { kind: 'attack' | 'save' | 'check' | 'd20'; ability?: Ability; skill?: string }; who: 'bearer'; op: 'add'; value: number; label: string }>;
} {
  if (stat === 'abilityScore' && only.ability) {
    const abCn = ABIL_CN[only.ability];
    const name = only.set ? `调整：${abCn} = ${n}` : `调整：${abCn} ${n > 0 ? '+' : '−'}${Math.abs(n)}`;
    return {
      name, duration: { manual: true },
      statics: [{ kind: 'abilityScore', ability: only.ability, ...(only.set ? { set: n } : { bonus: n }) }],
    };
  }
  // 「感知豁免」「察觉检定」：指定了属性 / 技能就写进名字
  const what = only.skill ? `${only.skill}检定` : only.ability ? `${ABIL_CN[only.ability]}${stat === 'save' ? '豁免' : '检定'}` : MOD_CN[stat];
  const name = `调整：${what} ${n > 0 ? '+' : '−'}${Math.abs(n)}${stat === 'speed' ? ' 尺' : ''}`;
  if (stat === 'attack' || stat === 'save' || stat === 'check' || stat === 'd20') {
    const on = { kind: stat, ...(only.ability && !only.skill ? { ability: only.ability } : {}), ...(only.skill ? { skill: only.skill } : {}) };
    return { name, duration: { manual: true }, rollMods: [{ on, who: 'bearer', op: 'add', value: n, label: name }] };
  }
  return { name, duration: { manual: true }, statics: [{ kind: stat as 'ac' | 'speed' | 'hpMax' | 'spellDc', bonus: n }] };
}

/** 指令框的帮助（/h）：[写法, 说明] */
export const HELP: Array<[string, string]> = [
  ['直接输入文本', '发送聊天消息'],
  ['/r 1d20+5, 2d6+3 说明', '公开掷骰（ad20 优势 · dd20 劣势 · 4d6kh3 取高）；/pr 私密掷骰'],
  ['/save dex 15 [说明]', '为选中单位掷豁免，支持附带原因说明'],
  ['/save dex 15 8d6 f h [说明]', '豁免与伤害（掷一次伤害，失败全额、成功减半；省略 h 则成功无伤害）'],
  ['/check perc [DC] [说明]', '为选中单位进行技能或属性检定（DC 与说明均可选，如 /check perc 听门后动静）'],
  ['/damage 8d6 f · /heal 2d6+3 · /temphp 5', '对选中单位造成伤害、治疗或赋予临时生命值（仅掷骰一次）'],
  ['/temphp 10 o · /damage 8d6 f o', '末尾加 o 表示 DM 暗中执行，结果不对玩家日志公开'],
  ['/cond 中毒 · /cond 力竭 2', '为选中单位施加状态（力竭可附带级数）；支持缩写如 毒、zd、poisoned'],
  ['/uncond 中毒', '移除选中单位的指定状态'],
  ['/mod ac -2 · /mod str =19 · /mod con +2', '为选中单位添加临时属性/数值调整（=19 为覆写属性值，支持 hp/speed/atk/d20/dc），点击效应标签 ✕ 移除'],
  ['/mod save dex 2 · /mod check perc 1', '添加豁免或检定加值（可指定属性或技能，省略则对全部生效）'],
  ['/next · /undo · /undo 3 · /undo #12', '下一回合 · 撤销最近 1/N 步 · 回滚到第 #12 笔日志之后'],
  ['/match 名称', '将法术、状态、专长、物品或怪物的规则原文发送至日志'],
  ['/h', '显示指令帮助'],
];

/** 伤害类型缩写表（帮助里显示） */
export const DAMAGE_HELP = DAMAGE.map(([cn, one, two]) => `${one}/${two} ${cn}`).join(' · ');
/** 属性缩写 */
export const ABIL_HELP = ABILS.map((a) => `${a} ${ABIL_CN[a]}`).join(' · ');
