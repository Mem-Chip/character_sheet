/**
 * 跑团沙盒：在命令行里「坐上桌」，用真的人物卡、真的怪物、真的规则书（和网页本地遭遇同一份）跑一场遭遇。
 * 给扮演 DM / 玩家的测试代理用 —— 单元测试只测单个能力，组合起来会不会出事要真打一场才知道。
 *
 *   npx tsx tools/playtest/table.ts <桌名> <子命令> [参数…]
 *
 * 桌面存在 .playtest/<桌名>.json（不进 git）：遭遇存档（起点 + 每笔事务的输入，骰面在磁带里）、棋子位置、带进来的人物卡。
 * 每次调用 = 读档重放 → 执行一条子命令 → 存档。子命令清单见 `help`。
 *
 * 和网页的对应关系：
 *   - 规则书 = RULE_FILES（官方手写 + AI 写的），没有资料库 / 房规层；
 *   - 棋子在一张方格地图上（1 格 = 5 尺），移动、借机攻击、射程、范围法术和战役遭遇（服务器）走一样的路；
 *   - 动作清单照战斗页的「动作」抽屉（app/pages/combat/Actor.tsx 的 actionsFor）列；
 *   - 日志文字用 app/lib/events.ts 的 describe，和网页日志一字不差。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  RuleBook, Session, createEncounter, makeCombatant, makeView, engineDice, gridFeet, footprint, lineCells,
  actionCosts, canPay, describeCost, effectiveAction, effectiveRange, maxTargets, requiresFails, weaponAction, grantedActions, concentrationOf,
  type Action, type Command, type Cost, type DiceSource, type DispatchResult, type EngineCtx, type GameEvent, type Positions, type SessionSave, type Settings,
} from '../../src/combat';
import { RULE_FILES } from '../../src/bridge/rule-files';
import { combatantFromSheet, carriedEffectsOf } from '../../src/bridge/from-sheet';
import { parseMonster, plain } from '../../src/bridge/from-monster';
import { pendingOf, applyPending } from '../../src/bridge/pending';
import { blankCharacter, type CharData, type SheetEnv } from '../../src/sheet';
import { createNodeEnv } from '../../src/sheet/node-env';
import { isActionKey } from '../../src/keys';
import { describe as describeEvent } from '../../app/lib/events';
import { spellTpl, cellHit, coveredCells, tplOrigin, type Grid } from '../../app/lib/area';

const ROOT = resolve(import.meta.dirname, '..', '..');
const DIR = resolve(ROOT, '.playtest');
const DATA5E = resolve(ROOT, 'data', '5etools', 'data');
const GRID: Grid = { size: 1, ox: 0, oy: 0 };

interface Table {
  save: SessionSave;
  tokens: Record<string, { x: number; y: number }>;
  /** 带进来的人物卡（写回 / 重算用） */
  cards: Record<string, CharData>;
  /** 下面几颗骰子指定点数（按掷的先后，一颗一个数）；用完了才随机 */
  forced: number[];
  /** 已经打印过的事件序号（只打印新的） */
  shown: number;
  cover: boolean;
  /** 自增编号 */
  nextPc: number;
  nextMon: number;
}

/* ───────────── 读写桌面 ───────────── */

const tableName = process.argv[2];
const sub = process.argv[3];
const args = process.argv.slice(4);

function fileOf(name: string) { return resolve(DIR, `${name}.json`); }

function loadTable(name: string): Table {
  const f = fileOf(name);
  if (!existsSync(f)) throw new Error(`没有这张桌子：${name}（先 new）`);
  return JSON.parse(readFileSync(f, 'utf8'));
}
function saveTable(name: string, t: Table) {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(fileOf(name), JSON.stringify(t));
}

/* ───────────── 引擎 ───────────── */

const rules = new RuleBook(RULE_FILES);
let table: Table;
let session: Session;

/** 骰子：先用指定点数（forced），用完了随机 */
const dice: DiceSource = {
  id: 'engine',
  roll: (reqs) => reqs.map((r) => Array.from({ length: r.count }, () => {
    const f = table.forced.shift();
    if (f !== undefined) return Math.max(1, Math.min(r.faces, f));
    return engineDice().roll([{ faces: r.faces, count: 1 }], '')![0][0];
  })),
};

function ctx(): EngineCtx {
  return {
    rules,
    diceFor: () => dice,
    positions: () => {
      const st = session?.state;
      if (!st) return null;
      const out: Positions = {};
      for (const [id, t] of Object.entries(table.tokens)) {
        if (st.combatants[id]) out[id] = { x: t.x, y: t.y, s: footprint(session.view(id).size) };
      }
      return Object.keys(out).length ? out : null;
    },
    diagonal: () => '5',
    cover: () => table.cover,
  };
}

let envP: Promise<SheetEnv> | null = null;
const env = () => (envP ??= createNodeEnv());

/* ───────────── 输出 ───────────── */

const out: string[] = [];
const say = (s = '') => out.push(s);

const nameOf = (id: unknown) => session.state.combatants[String(id)]?.name ?? String(id);

function printNewEvents(events: GameEvent[]) {
  for (const ev of events) {
    if (ev.seq <= table.shown) continue;
    table.shown = Math.max(table.shown, ev.seq);
    let line;
    try { line = describeEvent(ev, nameOf); } catch (e) { line = { text: `〔日志渲染出错：${ev.type} ${(e as Error).message}〕` }; }
    if (ev.type === 'ruleError') say(`  ‼ 规则出错：${JSON.stringify(ev.payload)}`);
    if (!line) continue;
    say(`  ${line.text}${line.receipt ? `   〔${line.receipt}〕` : ''}`);
    for (const s of line.sub ?? []) say(`      · ${s}`);
  }
}

function printDecision() {
  const p = session.pending;
  if (!p) return;
  const d = p.decision;
  say('');
  say(`▶ 等待决定 [${d.kind}]（问的是 ${d.to}）：${d.prompt}`);
  d.options.forEach((o, i) => say(`    ${i + 1}. ${o.id} — ${o.label}${o.detail ? `（${o.detail}）` : ''}${o.group ? ` [组 ${o.group}]` : ''}`));
  for (const q of d.questions ?? []) say(`    ? ${q.id} — ${q.text}${q.guess !== undefined ? `（推测：${q.guess ? '是' : '否'}）` : ''}`);
  if (d.kind === 'number') say(`    范围 ${d.min ?? 0}～${d.max ?? ''}`);
  if (d.multi) say('    （可多选）');
  say(`    默认：${JSON.stringify(d.default)}`);
  say(`    回答：decide <序号（逗号分隔多选）| id:选项id | none | yes | no | 数字 | JSON>   放弃：cancel`);
}

function after(r: DispatchResult) {
  if (r.status === 'rejected') { say(`✗ 被拒绝：${r.reason}`); return; }
  // 被推、被拉、传送、召唤物入场：棋子跟着走
  const evs = r.status === 'done' ? r.events : r.preview;
  for (const ev of evs) {
    if (ev.type !== 'moved') continue;
    const p = ev.payload as { id: string; to?: { x: number; y: number } };
    if (p.to && session.state.combatants[p.id]) table.tokens[p.id] = { x: p.to.x, y: p.to.y };
  }
  printNewEvents(session.events);
  if (r.status === 'pending') printNewEvents(r.preview);
  printDecision();
}

function hpText(id: string) {
  const c = session.state.combatants[id];
  const v = session.view(id);
  return `HP ${c.live.hp}/${v.hpMax}${c.live.tempHp ? ` +${c.live.tempHp}临` : ''}`;
}

function effectsText(id: string) {
  const list = Object.values(session.state.effects).filter((e) => e.bearer === id).map((e) => e.name + ((e as { level?: number }).level ? `(${(e as { level?: number }).level})` : ''));
  const conc = session.peek((tx) => concentrationOf(tx, id));
  return [...list, ...(conc ? [`专注:${(conc as { name?: string }).name ?? '?'}`] : [])].join('、');
}

function economyText(id: string) {
  const e = session.state.combatants[id].economy as unknown as Record<string, number>;
  return `动作${e.action} 附赠${e.bonus} 反应${e.reaction} 移动${e.move}尺${e.attacksLeft !== undefined ? ` 剩余攻击${e.attacksLeft}` : ''}`;
}

function status() {
  const st = session.state;
  const cur = st.round !== null ? st.order[st.turnIndex] : null;
  say(st.round === null ? '〔战斗未开始〕' : `〔第 ${st.round} 轮，轮到 ${nameOf(cur)}（${cur}）〕`);
  const ids = st.round !== null ? [...st.order, ...Object.keys(st.combatants).filter((x) => !st.order.includes(x))] : Object.keys(st.combatants);
  for (const id of ids) {
    const c = st.combatants[id];
    if (!c) continue;
    const v = session.view(id);
    const t = table.tokens[id];
    const flags = [c.live.dead ? '死亡' : '', c.live.hp <= 0 && !c.live.dead && c.kind === 'pc' ? `濒死 豁免✓${c.live.deathSaves?.s ?? 0}✗${c.live.deathSaves?.f ?? 0}` : ''].filter(Boolean).join(' ');
    say(`${id === cur ? '→' : ' '} ${id.padEnd(4)} ${c.name}［${c.side}${c.initiative !== null ? ` 先攻${c.initiative}` : ''}］ ${hpText(id)} AC${v.ac}${t ? ` @(${t.x},${t.y})` : ''}${flags ? ' ' + flags : ''}${effectsText(id) ? ` {${effectsText(id)}}` : ''}`);
  }
  if (cur) say(`  当前行动者经济：${economyText(cur)}`);
  printMap();
  printDecision();
}

function printMap() {
  const toks = Object.entries(table.tokens).filter(([id]) => session.state.combatants[id]);
  if (!toks.length) return;
  const cells = new Map<string, string>();
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const legend: string[] = [];
  toks.forEach(([id, t], i) => {
    const mark = String.fromCharCode(i < 26 ? 65 + i : 97 + i - 26);
    const n = footprint(session.view(id).size);
    for (let dx = 0; dx < n; dx++) for (let dy = 0; dy < n; dy++) cells.set(`${t.x + dx},${t.y + dy}`, mark);
    x0 = Math.min(x0, t.x); y0 = Math.min(y0, t.y); x1 = Math.max(x1, t.x + n - 1); y1 = Math.max(y1, t.y + n - 1);
    legend.push(`${mark}=${id}`);
  });
  x0 -= 1; y0 -= 1; x1 += 1; y1 += 1;
  if ((x1 - x0) * (y1 - y0) > 3000) { say('  （地图太大不画了）'); return; }
  const walls = new Set(Object.keys(session.state.terrain ?? {}));
  say(`  地图 x ${x0}..${x1}, y ${y0}..${y1}（1 格 5 尺）  ${legend.join(' ')}`);
  say('     ' + Array.from({ length: x1 - x0 + 1 }, (_, i) => String((x0 + i) % 10)).join(''));
  for (let y = y0; y <= y1; y++) {
    let row = '';
    for (let x = x0; x <= x1; x++) row += cells.get(`${x},${y}`) ?? (walls.has(`${x},${y}`) ? '~' : '.');
    say(`  ${String(y).padStart(3)}${row}`);
  }
}

/* ───────────── 动作清单（照 Actor.tsx 的 actionsFor，去掉界面部分） ───────────── */

interface Item { ref: string; group: string; name: string; sub: string; action: Action; ok: boolean; why: string; slot: { min: number; max?: number } | null; manual?: boolean; passive?: boolean }

function actionsFor(id: string, spells: Array<Record<string, any>>): Item[] {
  const s = session;
  const c = s.state.combatants[id];
  const v = s.view(id);
  const names = v.resourceNames ?? {};
  const inCombat = s.state.round !== null;
  const outList: Item[] = [];
  for (const row of v.attacks) {
    const can = !c.live.dead && (!inCombat || c.economy.attacksLeft > 0 || c.economy.action > 0);
    outList.push({
      ref: `weapon:${row.id}`, group: '武器攻击', name: row.name + (row.held === false ? '（未持握）' : ''),
      sub: `${row.bonus >= 0 ? '+' : ''}${row.bonus} · ${row.damage} ${row.damageType}${row.mastery ? ` · 精通${row.mastery}` : ''}${row.range ? ` · 射程${row.range}` : ''}${row.reach ? ' · 触及' : ''}`,
      action: weaponAction(row), slot: null, ok: can, why: can ? '' : '动作与攻击次数已耗尽',
    });
  }
  for (const key of v.sources) {
    if (!/^[^:]+:spell:/.test(key) || rules.entry(key)?.actions?.length) continue;
    const nm = key.slice(key.indexOf(':spell:') + ':spell:'.length);
    const sp = spells.find((x) => x.name === nm);
    const level = Number(sp?.level ?? 1);
    outList.push({
      ref: `manual:${nm}`, group: '法术（未自动化）', name: nm, sub: level ? `${level} 环` : '戏法',
      action: { id: 'manual', name: nm, activation: 'none', root: [] } as unknown as Action, slot: level > 0 ? { min: level } : null,
      ok: !c.live.dead, why: '', manual: true,
    });
  }
  const granted = new Set(s.peek((tx) => grantedActions(tx, id)));
  const spellLive = (key: string) =>
    Object.values(s.state.effects).some((e) => (e.bearer === id || e.source === id) && e.key.split('#')[0] === key)
    || Object.values(s.state.zones ?? {}).some((z) => z.source === id && z.entryKey === key);
  const own = new Set(v.sources);
  const keys = [...v.sources, ...rules.keys().filter(isActionKey), ...[...granted].map((r) => r.split('#')[0])];
  const seen = new Set<string>();
  for (const key of keys) {
    const e = rules.entry(key) ?? v.entries?.[key];
    if (!e?.actions?.length || seen.has(key)) continue;
    seen.add(key);
    for (const [i, a] of e.actions.entries()) {
      if (a.trigger) continue;
      const isGranted = granted.has(`${key}#${a.id}`);
      if (!own.has(key) && !isActionKey(key) && !isGranted) continue;
      if (i > 0 && s.peek((tx) => requiresFails(tx, id, a))) continue;
      if (i > 0 && /:spell:/.test(key) && !isGranted && !(a.cost ?? []).some((k) => 'slot' in k)
        && (e.actions[0].concentration || a.requires === undefined && !spellLive(key))) continue;
      const eff = s.peek((tx) => effectiveAction(tx, id, a));
      const costs = actionCosts(eff);
      const ok = s.peek((tx) => canPay(tx, id, costs));
      const slotCost = (a.cost ?? []).find((k): k is Extract<Cost, { slot: unknown }> => 'slot' in k);
      const group = (a.tags ?? []).includes('spell') ? '法术' : (a.tags ?? []).includes('item') ? '物品' : isActionKey(key) ? '通用动作' : '特性';
      const t = a.targeting;
      const tgt = t ? `目标:${t.type}${t.type === 'area' && t.area ? `(${t.area.shape} ${t.area.radius ?? t.area.size ?? t.area.length ?? ''}尺)` : ''}${t.range !== undefined ? ` 射程${t.range}` : ''}` : '';
      outList.push({
        ref: `${key}#${a.id}`, group, name: a.name,
        sub: [typeof eff.activation === 'string' ? eff.activation : '', ...(a.cost ?? []).map((k) => describeCost(k, names)), a.concentration ? '专注' : '', tgt].filter(Boolean).join(' · '),
        action: a, slot: (slotCost?.slot as Item['slot']) ?? null,
        ok, why: ok ? '' : `付不起：${costs.map((k) => describeCost(k, names)).join('、')}`,
      });
    }
  }
  for (const key of new Set(v.sources)) {
    const e = rules.entry(key) ?? v.entries?.[key];
    if (!e || e.automation === 'manual') continue;
    for (const t of e.triggers ?? []) outList.push({ ref: `${key}~${t.id}`, group: '时机触发（自动问）', name: t.label ?? e.name ?? t.id, sub: [t.on].flat().join('/'), action: { id: t.id, name: t.id, activation: 'none', root: [] } as unknown as Action, slot: null, ok: true, why: '', passive: true });
    for (const a of (e.actions ?? []).filter((x) => x.trigger)) outList.push({ ref: `${key}~${a.id}`, group: '时机触发（自动问）', name: a.name, sub: [a.trigger!.on].flat().join('/'), action: a, slot: null, ok: true, why: '', passive: true });
  }
  return outList;
}

function freeSlots(id: string, min: number, max = 9): number[] {
  const c = session.state.combatants[id];
  const v = session.view(id);
  return Object.keys(v.slots).map(Number).filter((L) => L >= min && L <= max && (v.slots[L] ?? 0) - (c.live.slotsUsed[L] ?? 0) > 0).sort((a, b) => a - b);
}

/* ───────────── 怪物 / 原文 ───────────── */

let bestiary: Array<Record<string, any>> | null = null;
function monsters(): Array<Record<string, any>> {
  return (bestiary ??= JSON.parse(readFileSync(resolve(DATA5E, 'bestiary', 'bestiary-xmm.json'), 'utf8')).monster);
}
function findMonster(q: string) {
  const list = monsters();
  return list.find((m) => m.name === q) ?? list.find((m) => String(m.ENG_name ?? '').toLowerCase() === q.toLowerCase());
}

function flatText(x: unknown, depth = 0): string[] {
  if (typeof x === 'string') return [plain(x)];
  if (Array.isArray(x)) return x.flatMap((y) => flatText(y, depth));
  if (x && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    const head = typeof o.name === 'string' && depth > 0 ? [`【${plain(o.name)}】`] : [];
    const body = ['entries', 'items', 'entry', 'rows', 'headerEntries', 'entriesHigherLevel'].flatMap((k) => (o[k] ? flatText(o[k], depth + 1) : []));
    return [...head, ...body];
  }
  return [];
}

function walkJson(dir: string, fn: (file: string, data: unknown) => void) {
  for (const f of readdirSync(dir)) {
    const p = resolve(dir, f);
    if (statSync(p).isDirectory()) walkJson(p, fn);
    else if (f.endsWith('.json') && !/index|search|fluff/.test(f)) {
      try { fn(p, JSON.parse(readFileSync(p, 'utf8'))); } catch { /* 坏文件跳过 */ }
    }
  }
}

function lookupText(q: string) {
  let hits = 0;
  walkJson(DATA5E, (file, data) => {
    const visit = (x: unknown) => {
      if (hits >= 6) return;
      if (Array.isArray(x)) { x.forEach(visit); return; }
      if (!x || typeof x !== 'object') return;
      const o = x as Record<string, unknown>;
      if ((o.name === q || String(o.ENG_name ?? '').toLowerCase() === q.toLowerCase()) && (o.entries || o.entry)) {
        hits++;
        const where = [o.source, o.className, o.subclassShortName, o.level !== undefined ? `${o.level}级/环` : ''].filter(Boolean).join(' ');
        say(`── ${o.name}（${o.ENG_name ?? ''}）${where} · ${file.slice(DATA5E.length + 1)}`);
        for (const line of flatText(o.entries ?? o.entry)) say(line);
        if (o.entriesHigherLevel) for (const line of flatText(o.entriesHigherLevel)) say(line);
        say('');
        return;
      }
      for (const v of Object.values(o)) if (v && typeof v === 'object') visit(v);
    };
    visit(data);
  });
  if (!hits) say(`5etools 数据里没找到「${q}」（名字要和站点中文名完全一致，或用英文名）`);
}

/* ───────────── 参数 ───────────── */

function parseArgs(list: string[]) {
  const pos: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split(/=(.*)/s);
      if (v !== undefined) flags[k] = v;
      else if (i + 1 < list.length && !list[i + 1].startsWith('--') && !BOOL_FLAGS.has(k)) flags[k] = list[++i];
      else flags[k] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}
const BOOL_FLAGS = new Set(['force', 'reaction', 'cover', 'join', 'raw', 'free']);
const xy = (s: string | true | undefined) => {
  if (typeof s !== 'string') return null;
  const [x, y] = s.split(',').map(Number);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
};

/* ───────────── 子命令 ───────────── */

const HELP = `
跑团沙盒：npx tsx tools/playtest/table.ts <桌名> <子命令> [参数]

摆桌
  new [--cover] [--settings JSON]        开一张新桌（--cover：自动算掩护）
  pcs                                     列出可用的测试人物卡（tests/fixtures/chars.json）
  pc <卡ID或卡文件.json> [x y] [--id p1] [--spells "火球术,护盾术,火焰箭"] [--join]
                                          带一张人物卡上桌。测试卡大多没准备法术，用 --spells 给（戏法也写这里）；
                                          --join：战斗中途加入并掷先攻
  monster <怪物名> [x y] [--id m1] [--n 数量] [--hp 数值] [--side enemy] [--join]   从 2024 怪物图鉴（XMM）加怪
  monsters <关键字>                       搜怪物名
  place <id> <x> <y>                      直接摆棋子（不扣移动力、不触发借机，摆位 / 被推 / 传送用）
  remove <id>                             移出遭遇

战斗
  start [id…]                             开始战斗（掷先攻；给了 id 就只让这些人参战）
  status                                  全场状态 + 地图
  show <id>                               一个人的详细数值、动作经济、资源、法术位、能力键
  actions <id>                            能用的动作清单（带序号；ok=付得起）
  act <id> <序号|ref|名字> [目标id…] [--slot 环] [--at x,y] [--origin x,y] [--reaction] [--force] [--opt JSON] [--form 怪物名]
                                          用一个动作 / 武器攻击 / 法术。范围法术用 --at 给落点（格坐标，可带小数；
                                          锥 / 线 --at 给方向点，从点出发的锥线再加 --origin）。不给目标就按范围自动圈人
  manual <id> <法术名> [目标…] [--slot 环]   施放没自动化的法术（只付代价，效果要手动处理）
  move <id> <x> <y>                       在自己回合里走过去（扣移动力，触发借机攻击 / 区域）；不在回合里 = place
  roll <id> <save|check|attack> [属性|技能] [--dc N]   掷一次检定 / 豁免
  next                                    结束当前回合
  end                                     结束战斗
  decide <回答>                           回答等待中的决定：序号 / 选项id（逗号分隔）、none、yes、no、数字、或 JSON
  cancel                                  放弃等待中的这一步
  undo [n] / redo                         撤销最后 n 笔 / 重放最后一步（可选能力全部重新问）
  cmd '<JSON>'                            直接发一条引擎命令（damage / heal / applyEffect / rest / setTerrain …，见 src/combat/types.ts 的 Command）
  dice <点数…>                            指定接下来几颗骰子的点数（按掷的先后，一颗一个）
  log [n]                                 最近 n 行日志（默认 40）
  events [n] [--raw]                      最近 n 个原始事件（JSON，查 bug 用）
  writeback <id> [--save 卡.json]         模拟「归档」：把遭遇里的变化写回人物卡，列出卡上变了哪些字段，再重算一遍卡；
                                          --save 把归档后的卡存成文件（下一场用 pc 卡.json 带上桌，测跨遭遇记账）
  tx [n]                                  最近 n 笔事务（序号给 override / reroll 用）
  override <事务序号> '<JSON>'            DM 事后裁定：{"roll":第几次掷骰,"outcome":"hit|miss|crit|success|fail"} 或
                                          {"damage":第几次伤害,"amounts":{"火焰":5}}，从那笔起重放
  reroll <事务序号> <tape> <term> <face> [--value 点数] [--heroic --who id]   事后重骰一颗骰子（DM / 英雄激励）

查资料
  entry <键或名字片段>                    规则书里这条能力的战斗数据（JSON）
  text <名字>                             5etools 原文（法术、特性、专长、物品、怪物、状态…）
`;

async function main() {
  if (!tableName || tableName === 'help' || !sub || sub === 'help') { console.log(HELP); return; }
  if (sub === 'new') {
    const { flags } = parseArgs(args);
    const settings = typeof flags.settings === 'string' ? JSON.parse(flags.settings) as Partial<Settings> : {};
    table = { save: { base: createEncounter(tableName, settings), inputs: [], pending: null }, tokens: {}, cards: {}, forced: [], shown: 0, cover: !!flags.cover, nextPc: 1, nextMon: 1 };
    session = new Session(table.save.base, ctx());
    table.save = session.save();
    saveTable(tableName, table);
    console.log(`开了一张新桌：${tableName}`);
    return;
  }
  table = loadTable(tableName);
  table.forced ??= [];
  session = Session.restore(table.save, ctx());
  const { pos, flags } = parseArgs(args);
  const dispatch = (cmd: Command) => after(session.dispatch(cmd, 'dm'));

  switch (sub) {
    case 'pcs': {
      const chars = JSON.parse(readFileSync(resolve(ROOT, 'tests', 'fixtures', 'chars.json'), 'utf8')) as Array<{ id: string; char: CharData }>;
      for (const c of chars) say(`${c.id.padEnd(22)} ${(c.char.classes as Array<{ name: string; level: number; subclass: string }> | undefined ?? []).map((k) => `${k.name}${k.level}${k.subclass ? `(${k.subclass})` : ''}`).join(' / ')}`);
      say('也可以给一个人物卡 JSON 文件的路径（格式同 chars.json 里的 char，可以拷一份改等级 / 法术 / 装备）。');
      break;
    }
    case 'pc': {
      const ref = pos[0];
      let char: CharData;
      if (ref && existsSync(ref)) char = { ...blankCharacter(), ...JSON.parse(readFileSync(ref, 'utf8')) };
      else {
        const chars = JSON.parse(readFileSync(resolve(ROOT, 'tests', 'fixtures', 'chars.json'), 'utf8')) as Array<{ id: string; char: CharData }>;
        const hit = chars.find((c) => c.id === ref);
        if (!hit) throw new Error(`没有这张卡：${ref}（pcs 看清单）`);
        char = { ...blankCharacter(), ...structuredClone(hit.char) };
      }
      // 测试卡大多没准备法术：--spells 给一串（戏法也写这里），记成「已准备」，职业按第一个施法职业
      if (typeof flags.spells === 'string') {
        const cls = (char.classes as Array<{ name: string }> | undefined)?.[0]?.name;
        const have = new Set(((char.spells ?? []) as Array<{ name: string }>).map((s) => s.name));
        char.spells = [...(char.spells ?? []), ...flags.spells.split(/[,，]/).map((n) => n.trim()).filter((n) => n && !have.has(n)).map((name) => ({ name, prepared: true, ...(cls ? { cls } : {}) }))];
      }
      const e = await env();
      const id = typeof flags.id === 'string' ? flags.id : `p${table.nextPc++}`;
      const sheet = await e.compute(char);
      const c = combatantFromSheet(e, char, sheet, { id });
      table.cards[id] = char;
      if (pos[1] !== undefined) table.tokens[id] = { x: Number(pos[1]), y: Number(pos[2]) };
      dispatch({ type: 'addCombatant', combatant: c, effects: carriedEffectsOf(char, id), ...(flags.join ? { joinInitiative: true } : {}) });
      say(`上桌：${id} = ${c.name}（${hpText(id)} AC${session.view(id).ac}）`);
      break;
    }
    case 'monster': {
      const m = findMonster(pos[0] ?? '');
      if (!m) throw new Error(`图鉴里没有「${pos[0]}」（monsters <关键字> 搜一下）`);
      const parsed = parseMonster(m);
      const n = Number(flags.n ?? 1);
      for (let i = 0; i < n; i++) {
        const id = typeof flags.id === 'string' && n === 1 ? flags.id : `m${table.nextMon++}`;
        const view = makeView({ ...parsed.view, name: n > 1 || !flags.id ? `${parsed.view.name}${id.replace(/^m/, '')}` : parsed.view.name, sources: [...(parsed.view.sources ?? []), parsed.key] });
        const hp = flags.hp !== undefined ? Number(flags.hp) : undefined;
        if (pos[1] !== undefined) table.tokens[id] = { x: Number(pos[1]) + i, y: Number(pos[2]) };
        dispatch({ type: 'addCombatant', combatant: makeCombatant({ id, kind: 'monster', view, hp, side: typeof flags.side === 'string' ? flags.side : undefined }), ...(flags.join ? { joinInitiative: true } : {}) });
        say(`上桌：${id} = ${view.name}（${hpText(id)} AC${view.ac}）`);
      }
      if (parsed.auto.length) say(`  自动处理：${parsed.auto.join('；')}`);
      for (const nt of parsed.notes) say(`  需要 DM 手动处理【${nt.group}·${nt.name}】${nt.text.slice(0, 160)}${nt.text.length > 160 ? '…' : ''}`);
      break;
    }
    case 'monsters': {
      const q = pos[0] ?? '';
      for (const m of monsters().filter((x) => String(x.name).includes(q) || String(x.ENG_name ?? '').toLowerCase().includes(q.toLowerCase())).slice(0, 40)) {
        say(`${m.name}（${m.ENG_name}） CR ${typeof m.cr === 'object' ? m.cr.cr : m.cr}`);
      }
      break;
    }
    case 'place': {
      const id = pos[0];
      if (!session.state.combatants[id]) throw new Error(`没有 ${id}`);
      table.tokens[id] = { x: Number(pos[1]), y: Number(pos[2]) };
      say(`${nameOf(id)} 摆到 (${pos[1]},${pos[2]})`);
      break;
    }
    case 'remove': dispatch({ type: 'removeCombatant', id: pos[0] }); delete table.tokens[pos[0]]; break;
    case 'start': dispatch({ type: 'startCombat', ...(pos.length ? { ids: pos } : {}) }); say(''); status(); break;
    case 'status': status(); break;
    case 'show': {
      const id = pos[0];
      const c = session.state.combatants[id];
      if (!c) throw new Error(`没有 ${id}`);
      const v = session.view(id);
      say(`${id} ${c.name}［${c.kind}/${c.side}，控制者 ${c.controller}］ ${hpText(id)} AC${v.ac} 速度${v.speed} 体型${v.size ?? '中型'} 熟练${v.pb}`);
      say(`  属性 ${Object.entries(v.score).map(([k, n]) => `${k}${n}(${v.mod[k as keyof typeof v.mod] >= 0 ? '+' : ''}${v.mod[k as keyof typeof v.mod]})`).join(' ')}`);
      say(`  豁免 ${Object.entries(v.save).map(([k, n]) => `${k}${n >= 0 ? '+' : ''}${n}`).join(' ')}`);
      if (v.spell) say(`  施法 DC${v.spell.dc} 攻击+${v.spell.atk} 属性${v.spell.ability}`);
      const slots = Object.entries(v.slots).map(([L, n]) => `${L}环 ${n - (c.live.slotsUsed[Number(L)] ?? 0)}/${n}`);
      if (slots.length) say(`  法术位 ${slots.join('，')}`);
      const res = Object.entries(v.resources).map(([k, n]) => `${v.resourceNames?.[k] ?? k} ${n - (c.live.resourcesUsed[k] ?? 0)}/${n}`);
      if (res.length) say(`  资源 ${res.join('，')}`);
      say(`  经济 ${economyText(id)}`);
      say(`  效应 ${effectsText(id) || '无'}`);
      if (v.resist?.length || v.immune?.length || v.vuln?.length) say(`  抗性${JSON.stringify(v.resist ?? [])} 免疫${JSON.stringify(v.immune ?? [])} 易伤${JSON.stringify(v.vuln ?? [])}`);
      say(`  能力键（${v.sources.length}）：${v.sources.join(' | ')}`);
      const noData = v.sources.filter((k) => !rules.entry(k) && !v.entries?.[k]);
      if (noData.length) say(`  其中规则书里没有战斗数据的：${noData.join(' | ')}`);
      break;
    }
    case 'actions': {
      const id = pos[0];
      if (!session.state.combatants[id]) throw new Error(`没有 ${id}`);
      const spells = (await env()).store.spellsAny as Array<Record<string, any>>;
      const list = actionsFor(id, spells);
      let group = '';
      list.forEach((it, i) => {
        if (it.group !== group) { group = it.group; say(`【${group}】`); }
        say(`  ${String(i + 1).padStart(3)}. ${it.ok ? ' ' : '✗'} ${it.name} — ${it.sub}${it.slot ? ` [法术位≥${it.slot.min}，可用 ${freeSlots(id, it.slot.min, it.slot.max).join('/') || '无'}]` : ''}${it.why ? `（${it.why}）` : ''}   ${it.ref}`);
      });
      break;
    }
    case 'act': {
      const id = pos[0];
      if (!session.state.combatants[id]) throw new Error(`没有 ${id}`);
      const spells = (await env()).store.spellsAny as Array<Record<string, any>>;
      const list = actionsFor(id, spells).filter((x) => !x.passive);
      const all = actionsFor(id, spells);
      const q = pos[1] ?? '';
      const it = /^\d+$/.test(q) ? all[Number(q) - 1] : list.find((x) => x.ref === q) ?? list.find((x) => x.name === q) ?? list.find((x) => x.name.includes(q));
      if (!it || it.passive) throw new Error(`${id} 没有这个动作：${q}（actions ${id} 看清单）`);
      let slotLevel: number | undefined;
      if (it.slot) {
        const avail = freeSlots(id, it.slot.min, it.slot.max);
        const want = flags.slot !== undefined ? Number(flags.slot) : undefined;
        slotLevel = want !== undefined ? want : avail[0];
        if (want !== undefined && !avail.includes(want)) say(`（注意：${want} 环位没有可用的，照样发给引擎看它怎么处理）`);
      }
      let targets = pos.slice(2);
      if (it.manual) {
        dispatch({ type: 'manualCast', actor: id, spell: it.name, slotLevel, activation: 'action', concentration: false, targets, force: flags.force ? true : undefined } as unknown as Command);
        break;
      }
      const t = it.action.targeting;
      let area: { cells: string[]; tpl: Record<string, unknown>; origin?: { x: number; y: number } } | undefined;
      if (t?.type === 'area' && t.area) {
        const at = xy(flags.at);
        const me = table.tokens[id];
        if (!at) say('（范围动作没给 --at 落点：不画范围，只按给的目标结算）');
        else {
          const n = footprint(session.view(id).size);
          const caster = me ? { x: me.x + n / 2, y: me.y + n / 2, half: n / 2 } : null;
          const self = t.range === 'self' || t.area.shape === 'cone' || t.area.shape === 'line';
          const origin = xy(flags.origin) ?? undefined;
          const tpl = spellTpl({ area: t.area, self }, GRID, caster, at, origin);
          if (!tpl) throw new Error('放不出范围（施法者不在地图上？）');
          const caught = Object.entries(table.tokens).filter(([cid, tk]) => {
            if (!session.state.combatants[cid]) return false;
            const k = footprint(session.view(cid).size);
            for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) if (cellHit(tpl, GRID, tk.x + i, tk.y + j)) return true;
            return false;
          }).map(([cid]) => cid);
          const o = tplOrigin(tpl);
          area = { cells: coveredCells(tpl, GRID).map((c) => `${c.x},${c.y}`), tpl: tpl as unknown as Record<string, unknown>, origin: { x: o.x, y: o.y } };
          if (!targets.length) targets = caught;
          say(`  范围 ${t.area.shape}：盖住 ${area.cells.length} 格，圈到 ${caught.map(nameOf).join('、') || '没人'}`);
          if (me && !self && typeof t.range === 'number') {
            const d = gridFeet(Math.floor(o.x) - me.x, Math.floor(o.y) - me.y);
            if (d > t.range) say(`  （网页会拦：落点 ${d} 尺，超出射程 ${t.range} 尺）`);
          }
        }
      }
      const needs = !!t && (t.type === 'creature' || t.type === 'area');
      if (needs && t?.type === 'creature') {
        const max = session.peek((tx) => maxTargets(tx, id, it.action, slotLevel));
        if (max !== null && targets.length > max) say(`  （网页最多让选 ${max} 个目标，这里给了 ${targets.length} 个）`);
        const range = session.peek((tx) => effectiveRange(tx, id, it.action)) ?? (typeof t.range === 'number' ? t.range : t.range === 'touch' || t.range === 'reach' ? 5 : null);
        const me = table.tokens[id];
        for (const tg of targets) {
          const tt = table.tokens[tg];
          if (range != null && me && tt) {
            const d = gridFeet(tt.x - me.x, tt.y - me.y);
            if (d > range) say(`  （网页会拦：${nameOf(tg)} 在 ${d} 尺外，射程 ${range} 尺）`);
          }
        }
      }
      const options: Record<string, unknown> = typeof flags.opt === 'string' ? JSON.parse(flags.opt) : {};
      if (flags.reaction && it.group === '武器攻击') options.as = 'reaction';
      if (typeof flags.form === 'string') {
        const m = findMonster(flags.form);
        if (!m) throw new Error(`图鉴里没有「${flags.form}」`);
        options.form = makeView(parseMonster(m).view);
      }
      const tags = it.action.tags ?? [];
      if ((tags.includes('wildshape') || tags.includes('familiar')) && !options.form) say('  （这个动作在网页上会先弹「选形态」：用 --form <怪物名> 给）');
      dispatch({
        type: 'useAction', actor: id, action: it.ref, targets: needs ? targets : targets.length ? targets : [id], slotLevel,
        ...(Object.keys(options).length ? { options } : {}), ...(flags.force ? { force: true } : {}), ...(area ? { area } : {}),
      });
      break;
    }
    case 'manual': {
      const id = pos[0];
      dispatch({ type: 'manualCast', actor: id, spell: pos[1], slotLevel: flags.slot !== undefined ? Number(flags.slot) : undefined, activation: 'action', concentration: false, targets: pos.slice(2) } as unknown as Command);
      break;
    }
    case 'move': {
      const id = pos[0];
      const to = { x: Number(pos[1]), y: Number(pos[2]) };
      const from = table.tokens[id];
      const st = session.state;
      const turn = !!from && st.round !== null && st.order[st.turnIndex] === id;
      if (!turn || !from) { table.tokens[id] = to; say(`不是 ${nameOf(id)} 的回合：直接摆到 (${to.x},${to.y})（不扣移动力）`); break; }
      const ft = gridFeet(to.x - from.x, to.y - from.y);
      const path = lineCells(from, to);
      const r = session.dispatch({ type: 'move', id, ft, path }, 'dm');
      if (r.status !== 'rejected') table.tokens[id] = to;
      say(`${nameOf(id)} 走 ${ft} 尺 → (${to.x},${to.y})`);
      after(r);
      break;
    }
    case 'roll': {
      const [id, kind, what] = pos;
      const abil = ['str', 'dex', 'con', 'int', 'wis', 'cha'].includes(what ?? '') ? what : undefined;
      dispatch({ type: 'roll', roller: id, kind: kind as 'save', ...(abil ? { ability: abil as 'str' } : what ? { skill: what } : {}), ...(flags.dc !== undefined ? { dc: Number(flags.dc) } : {}) });
      break;
    }
    case 'next': dispatch({ type: 'nextTurn' }); say(''); status(); break;
    case 'end': dispatch({ type: 'endCombat' }); break;
    case 'decide': {
      const p = session.pending;
      if (!p) throw new Error('没有等待中的决定');
      const d = p.decision;
      const raw = pos.join(' ').trim();
      let value: unknown;
      try { value = JSON.parse(raw); } catch { value = undefined; }
      if (raw === 'none') value = [];
      else if ((raw === 'yes' || raw === 'no') && d.kind === 'ask') value = Object.fromEntries((d.questions ?? []).map((q) => [q.id, raw === 'yes']));
      else if (d.kind === 'physicalDice' && raw === 'roll') value = 'roll';
      else if (d.kind === 'number') value = Number(raw);
      else if (d.kind === 'optionalTrigger' || d.kind === 'choose' || d.kind === 'slotLevel' || d.kind === 'targets') {
        if (!Array.isArray(value) && !(value && typeof value === 'object')) {
          // 纯数字 = 第几个选项（选项 id 自己也常是数字，混着认会选错）；按 id 选写 id:xxx
          value = raw.split(/[,，\s]+/).filter(Boolean).map((tok) => (/^\d+$/.test(tok) && d.options[Number(tok) - 1] ? d.options[Number(tok) - 1].id : tok.replace(/^id:/, '')));        }
      }
      if (value === undefined) value = raw;
      say(`（回答：${JSON.stringify(value)}）`);
      after(session.decide(value, d.id));
      break;
    }
    case 'cancel': session.cancelPending(); say('放弃了等待中的这一步'); break;
    case 'undo': {
      const n = Number(pos[0] ?? 1);
      session.undo(n);
      table.shown = Math.max(0, ...session.events.map((e) => e.seq));
      say(`撤销了 ${n} 笔（棋子位置不会自动退回，需要的话自己 place）`);
      status();
      break;
    }
    case 'redo': after(session.redoLast('all')); break;
    case 'cmd': after(session.dispatch(JSON.parse(pos.join(' ')) as Command, 'dm')); break;
    case 'dice': table.forced.push(...pos.map(Number).filter((n) => Number.isInteger(n) && n > 0)); say(`接下来的骰子：${table.forced.join(' ')}`); break;
    case 'log': {
      const n = Number(pos[0] ?? 40);
      const lines: string[] = [];
      for (const ev of session.events) {
        const line = describeEvent(ev, nameOf);
        if (line) lines.push(`${ev.seq}: ${line.text}${line.receipt ? `   〔${line.receipt}〕` : ''}${(line.sub ?? []).map((s) => `\n      · ${s}`).join('')}`);
      }
      say(lines.slice(-n).join('\n'));
      break;
    }
    case 'events': {
      const n = Number(pos[0] ?? 20);
      for (const ev of session.events.slice(-n)) say(`${ev.seq} ${ev.type} ← ${ev.cause ?? '-'} ${JSON.stringify(ev.payload)}`);
      break;
    }
    case 'writeback': {
      const id = pos[0];
      const char = table.cards[id];
      if (!char) throw new Error(`${id} 不是带人物卡上桌的`);
      const before = structuredClone(char);
      const p = pendingOf(session.state, id, { id: session.state.id, name: tableName, local: true } as never, session.transactions.length);
      if (!p) throw new Error('遭遇里没有这个人');
      const after2 = structuredClone(char);
      applyPending(after2, p);
      for (const k of new Set([...Object.keys(before), ...Object.keys(after2)])) {
        const a = JSON.stringify((before as Record<string, unknown>)[k]), b = JSON.stringify((after2 as Record<string, unknown>)[k]);
        if (a !== b) say(`  ${k}: ${a?.slice(0, 300)}  →  ${b?.slice(0, 300)}`);
      }
      const e = await env();
      const sheet = await e.compute(after2) as Record<string, any>;
      say(`  重算后的卡：HP ${JSON.stringify(sheet.hp ?? sheet.hpMax ?? '?').slice(0, 200)}`);
      if (flags.apply) { table.cards[id] = after2; say('  （已写进这张桌子保存的卡）'); }
      if (typeof flags.save === 'string') { writeFileSync(flags.save, JSON.stringify(after2, null, 1)); say(`  （归档后的卡存到 ${flags.save}，下一场 pc ${flags.save} 带上桌）`); }
      break;
    }
    case 'tx': {
      const n = Number(pos[0] ?? 15);
      const txs = session.transactions;
      txs.forEach((t, i) => { if (i >= txs.length - n) say(`#${i} ${JSON.stringify(t.input.cmd).slice(0, 160)}  （掷骰 ${t.input.tape.length} 次）`); });
      break;
    }
    case 'override': after(session.override(Number(pos[0]), JSON.parse(pos.slice(1).join(' ')))); break;
    case 'reroll': {
      const [i, tp, term, face] = pos.map(Number);
      after(session.rerollDie(i, { tape: tp, term, face }, { by: flags.heroic ? 'heroic' : 'dm', ...(typeof flags.who === 'string' ? { who: flags.who } : {}), ...(flags.value !== undefined ? { value: Number(flags.value) } : {}) }));
      break;
    }
    case 'entry': {
      const q = pos.join(' ');
      const keys = rules.keys().filter((k) => k === q || k.includes(q));
      if (!keys.length) { say(`规则书里没有含「${q}」的键`); break; }
      if (keys.length > 1 && !keys.includes(q)) { say(`匹配到 ${keys.length} 条：\n${keys.slice(0, 60).join('\n')}`); if (keys.length > 60) say('…'); break; }
      const k = keys.includes(q) ? q : keys[0];
      say(`${k}：\n${JSON.stringify(rules.entry(k), null, 1)}`);
      break;
    }
    case 'text': lookupText(pos.join(' ')); break;
    default: say(`不认识的子命令：${sub}`); say(HELP);
  }
  table.save = session.save();
  saveTable(tableName, table);
  console.log(out.join('\n'));
}

main().catch((e) => {
  console.log(out.join('\n'));
  console.error(`✗ ${(e as Error).message}`);
  process.exitCode = 1;
});
