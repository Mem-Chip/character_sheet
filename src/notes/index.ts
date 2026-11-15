/**
 * 备团资料夹（DM 面板）的纯逻辑：一堆本地文件 → 索引；链接解析；搜索；按标题切节。
 * 浏览器和测试共用，不碰 DOM、不碰存储。
 *
 * 不认任何目录名、文件名：所有功能只从目录树、文件名、标题、链接、文件头（YAML）推出来，
 * 所以别的 DM 的文件夹（Obsidian 库、随便一堆 Markdown）也能用。
 * 认的引用写法：[[文件名]]、[[文件名#标题]]、[[文件名|显示文字]]、[文字](相对路径.md#标题)、`路径.md`（行内代码）。
 */
import { Marked, type Token, type Tokens, type TokenizerExtension } from 'marked';

export interface NoteFile {
  /** 资料夹里的相对路径，用 / 分隔，如 `设定/NPC/阿尔卡.md` */
  path: string;
  /** 文本文件的内容；图片等二进制文件没有 */
  text?: string;
  /** 二进制文件（图片、PDF）的内容 */
  blob?: Blob;
  size: number;
  mtime: number;
}

export interface Heading {
  level: number;
  /** 标题的纯文本（去掉加粗、链接这些标记） */
  text: string;
  /** 页面里的锚点 id（同一文件里重名的加 -2、-3） */
  id: string;
  /** 在顶层 token 列表里的下标 */
  at: number;
}

export interface Doc {
  path: string;
  /** 文件名去掉扩展名 */
  name: string;
  /** 一级标题（没有就是文件名） */
  title: string;
  meta: Record<string, unknown>;
  aliases: string[];
  type?: string;
  tokens: Token[];
  headings: Heading[];
  /** 去掉标记的正文，搜索用 */
  plain: string;
}

/** 文本文件：能渲染成文档的 */
export const isText = (p: string) => /\.(md|markdown|txt)$/i.test(p);
export const isImage = (p: string) => /\.(png|jpe?g|gif|webp|svg|avif)$/i.test(p);
export const isPdf = (p: string) => /\.pdf$/i.test(p);
/** 导入时收哪些文件 */
export const wanted = (p: string) => isText(p) || isImage(p) || isPdf(p);
/** 导入时跳过的目录：点开头的（.git、.claude、.obsidian）、node_modules */
export const skipDir = (name: string) => name.startsWith('.') || name === 'node_modules';
export const MAX_FILE = 5 * 1024 * 1024;

export const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
export const dirName = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

// ---------------- 文件头 ----------------

/** 只认 YAML 最常见的几种写法：`键: 值`、`键: [a, b]`、下一行起的 `- a` 列表；`#` 后面是注释 */
export function parseFrontmatter(src: string): { meta: Record<string, unknown>; body: string } {
  const m = src.match(/^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!m) return { meta: {}, body: src };
  const meta: Record<string, unknown> = {};
  let listKey: string | null = null;
  const val = (s: string): unknown => {
    s = s.replace(/\s+#.*$/, '').trim();
    if (/^\[.*\]$/.test(s)) return s.slice(1, -1).split(',').map((x) => unquote(x.trim())).filter(Boolean);
    return unquote(s);
  };
  for (const line of m[1].split(/\r?\n/)) {
    if (/^\s*#/.test(line) || !line.trim()) continue;
    const item = line.match(/^\s+-\s+(.*)$/) ?? line.match(/^-\s+(.*)$/);
    if (item && listKey) { (meta[listKey] as unknown[]).push(val(item[1])); continue; }
    const kv = line.match(/^([^:\s][^:]*):\s*(.*)$/);
    if (!kv) continue;
    const k = kv[1].trim();
    if (kv[2].replace(/\s+#.*$/, '').trim() === '') { meta[k] = []; listKey = k; }
    else { meta[k] = val(kv[2]); listKey = null; }
  }
  return { meta, body: src.slice(m[0].length) };
}
const unquote = (s: string) => s.replace(/^(["'])(.*)\1$/, '$2');

// ---------------- 词法 ----------------

export interface WikiToken { type: 'wikilink'; raw: string; target: string; heading?: string; label?: string; embed: boolean }

/** [[文件#标题|显示文字]]、![[图片.png]] */
const wikilink: TokenizerExtension = {
  name: 'wikilink',
  level: 'inline',
  start: (src) => { const i = src.search(/!?\[\[/); return i < 0 ? undefined : i; },
  tokenizer(src) {
    const m = src.match(/^(!?)\[\[([^\[\]\n|#]*)(?:#([^\[\]\n|]*))?(?:\|([^\[\]\n]*))?\]\]/);
    if (!m) return undefined;
    return { type: 'wikilink', raw: m[0], target: m[2].trim(), heading: m[3]?.trim() || undefined, label: m[4]?.trim() || undefined, embed: m[1] === '!' } as WikiToken;
  },
};

// 单行换行照样换行（Obsidian 默认、中文文档常见的写法）
const md = new Marked({ gfm: true, breaks: true, extensions: [wikilink] });

export const lex = (src: string): Token[] => md.lexer(src);

/** 一串行内 token 的纯文本 */
export function plainOf(tokens: Token[] | undefined): string {
  if (!tokens) return '';
  let s = '';
  for (const t of tokens) {
    if (t.type === 'wikilink') { const w = t as unknown as WikiToken; s += w.label ?? (w.heading ? `${w.target}#${w.heading}` : w.target); }
    else if ('tokens' in t && t.tokens) s += plainOf(t.tokens);
    else if (t.type === 'br') s += '\n';
    else if ('text' in t) s += (t as { text: string }).text;
  }
  return s;
}

/** 整篇的纯文本（搜索用）：块之间换行 */
function plainBlocks(tokens: Token[]): string {
  const out: string[] = [];
  const walk = (ts: Token[]) => {
    for (const t of ts) {
      if (t.type === 'space' || t.type === 'hr') continue;
      if (t.type === 'list') walk((t as Tokens.List).items as unknown as Token[]);
      else if (t.type === 'table') {
        const tb = t as Tokens.Table;
        out.push(tb.header.map((c) => plainOf(c.tokens)).join(' | '));
        for (const r of tb.rows) out.push(r.map((c) => plainOf(c.tokens)).join(' | '));
      } else if (t.type === 'blockquote' || t.type === 'list_item') walk((t as Tokens.Blockquote).tokens);
      else if (t.type === 'code') out.push((t as Tokens.Code).text);
      else if ('tokens' in t && t.tokens) out.push(plainOf(t.tokens));
      else if ('text' in t) out.push((t as { text: string }).text);
    }
  };
  walk(tokens);
  return out.join('\n');
}

export function parseDoc(path: string, text: string): Doc {
  const { meta, body } = parseFrontmatter(text);
  const tokens = isText(path) && !/\.txt$/i.test(path) ? lex(body) : [{ type: 'code', raw: body, text: body, lang: 'text' } as Tokens.Code];
  const headings: Heading[] = [];
  const used = new Map<string, number>();
  tokens.forEach((t, at) => {
    if (t.type !== 'heading') return;
    const h = t as Tokens.Heading;
    const txt = plainOf(h.tokens).trim();
    const n = (used.get(txt) ?? 0) + 1;
    used.set(txt, n);
    headings.push({ level: h.depth, text: txt, id: n === 1 ? txt : `${txt}-${n}`, at });
  });
  const name = baseName(path);
  const h1 = headings.find((h) => h.level === 1);
  const aliasesRaw = meta.aliases ?? meta.alias;
  const aliases = (Array.isArray(aliasesRaw) ? aliasesRaw : aliasesRaw ? [aliasesRaw] : []).map(String).filter(Boolean);
  return {
    path, name, title: h1?.text || name, meta, aliases,
    type: typeof meta.type === 'string' ? meta.type : undefined,
    tokens, headings, plain: plainBlocks(tokens),
  };
}

// ---------------- 索引、链接 ----------------

export interface Vault {
  files: Map<string, NoteFile>;
  docs: Map<string, Doc>;
  /** 小写文件名 → 路径（重名的都在） */
  byName: Map<string, string[]>;
  /** 自动链接用：名字 → 跳转目标（单卡档案、名词表、合集表；按 `autoTypes` 控制开关） */
  names: Map<string, Target>;
  /** 正文里自动找名字的正则（没有名字就是 null） */
  nameRe: RegExp | null;
}

export interface VaultOptions {
  /** 正文里出现就自动加链接的文件类型（文件头的 type）；空 = 不自动链接 */
  autoTypes?: string[];
}
export const DEFAULT_AUTO_TYPES = ['人物', '地点', 'npc', 'NPC', 'character', 'location', 'place'];

const NAME_COL_RE = /^(名字|名称|姓名|词条|名词|角色|人物|地点|组织|角色名|人物名|地名|专有名词|name|term)$/i;
const LINK_COL_RE = /^(去哪里查|链接|详见|出处|来源|参见|档案|跳转|参考|位置|link|ref|source)$/i;
const COLLECTION_TYPE_RE = /合集|群像|名录|名单|词表|名词|图鉴|汇总|索引|glossary|roster|collection|index/i;
const DITTO_RE = /^(同上|同上行|〃)(?:[（(]\s*[“"「]?([^”"」()（）]+?)[”"」]?\s*[）)])?$/;
const SKIP_ENTRY_RE = /^(其余|其他|待定|暂无|无|—|-+)$/;

/** 把名词表/群像表里的名称单元格洗成可用词条（去标签/注释、按常见分隔符拆开） */
function extractTableNames(raw: string): string[] {
  const cleaned = raw
    .replace(/\[(?:建议|暂名|待定|待裁定)\]/g, '')
    .replace(/[（(][^（）()]*[）)]/g, '')
    .trim();
  if (!cleaned || SKIP_ENTRY_RE.test(cleaned)) return [];
  const parts = cleaned.split(/[、/；;]/).map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  for (const p of parts) {
    if (p.length < 2 || p.startsWith('_') || /^\d+$/.test(p) || SKIP_ENTRY_RE.test(p)) continue;
    // 跳过像“其余 65 名新生”这类带人数描述的占位短语
    if (/^(?:其余|其他|另有)\s*\d+/.test(p)) continue;
    out.push(p);
  }
  return out;
}

function cellTarget(v: Vault, cell: Tokens.TableCell, from: string, prev: Target | null): Target | null {
  const raw = plainOf(cell.tokens).trim();
  const ditto = raw.match(DITTO_RE);
  if (ditto) {
    if (!prev) return null;
    const sub = ditto[2]?.trim();
    if (sub) {
      const doc = v.docs.get(prev.path);
      const h = doc && findHeading(doc, sub);
      if (h) return { path: prev.path, heading: h };
    }
    return prev;
  }
  const walk = (ts: Token[]): Target | null => {
    for (const t of ts) {
      if (t.type === 'wikilink') {
        const w = t as unknown as WikiToken;
        if (!w.embed) {
          const target = resolveLink(v, w.target, w.heading, from);
          if (target) return target;
        }
      } else if (t.type === 'link') {
        const target = resolveHref(v, (t as Tokens.Link).href, from);
        if (target) return target;
      } else if ('tokens' in t && t.tokens) {
        const hit = walk(t.tokens);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(cell.tokens);
}

/** 没有明确写“去哪里查”表头时，检测是否某列绝大多数单元格都是短链接或“同上” */
function inferLinkCol(tb: Tokens.Table, nameCol: number): number {
  const cols = tb.header.length;
  for (let c = 0; c < cols; c++) {
    if (c === nameCol) continue;
    let nonEmpty = 0;
    let linkLike = 0;
    for (const r of tb.rows) {
      const cell = r[c];
      if (!cell) continue;
      const raw = plainOf(cell.tokens).trim();
      if (!raw || raw === '—' || raw === '-') continue;
      nonEmpty++;
      const hasLink = cell.tokens.some((t) => t.type === 'wikilink' || t.type === 'link');
      if (DITTO_RE.test(raw) || (hasLink && raw.length <= 40)) linkLike++;
    }
    if (nonEmpty >= 2 && linkLike / nonEmpty >= 0.6) return c;
  }
  return -1;
}

function collectTables(tokens: Token[], headings: Heading[]): { tb: Tokens.Table; heading?: Heading }[] {
  const out: { tb: Tokens.Table; heading?: Heading }[] = [];
  const headingAt = (idx: number) => [...headings].reverse().find((h) => h.at < idx);
  const walk = (ts: Token[], cur?: Heading) => {
    for (const t of ts) {
      if (t.type === 'table') out.push({ tb: t as Tokens.Table, heading: cur });
      else if (t.type === 'blockquote') walk((t as Tokens.Blockquote).tokens, cur);
      else if (t.type === 'list') {
        for (const it of (t as Tokens.List).items) walk(it.tokens, cur);
      }
    }
  };
  tokens.forEach((t, i) => {
    if (t.type === 'table') out.push({ tb: t as Tokens.Table, heading: headingAt(i) });
    else if (t.type === 'blockquote' || t.type === 'list') walk([t], headingAt(i));
  });
  return out;
}

export function buildVault(list: NoteFile[], opt: VaultOptions = {}): Vault {
  const files = new Map(list.map((f) => [f.path, f]));
  const docs = new Map<string, Doc>();
  const byName = new Map<string, string[]>();
  for (const f of list) {
    const k = baseName(f.path).toLowerCase();
    byName.set(k, [...(byName.get(k) ?? []), f.path]);
    if (f.text != null && isText(f.path)) docs.set(f.path, parseDoc(f.path, f.text));
  }
  const names = new Map<string, Target>();
  const baseVault: Vault = { files, docs, byName, names, nameRe: null };
  const autoList = opt.autoTypes ?? DEFAULT_AUTO_TYPES;
  if (autoList.length === 0) return baseVault;

  const auto = new Set(autoList);
  // 记录带“·”全名的首段短名候补，若有冲突则不自动链接，避免重名误跳
  const shortCandidates = new Map<string, Target | null>();
  const addName = (n: string, target: Target) => {
    if (n.length < 2 || n.startsWith('_')) return;
    if (!names.has(n)) names.set(n, target);
    const dot = n.indexOf('·');
    if (dot > 0) {
      const first = n.slice(0, dot).trim();
      if (first.length >= 2) {
        const existing = shortCandidates.get(first);
        if (existing === undefined) shortCandidates.set(first, target);
        else if (existing && (existing.path !== target.path || existing.heading?.id !== target.heading?.id)) {
          shortCandidates.set(first, null);
        }
      }
    }
  };

  // 1. 单独档案卡（人物 / 地点）优先级最高
  for (const d of docs.values()) {
    if (!d.type || !auto.has(d.type)) continue;
    for (const n of [d.name, d.title, ...d.aliases]) addName(n, { path: d.path });
  }

  // 2. 任意文档中的“名字 + 链接列”名词/索引表
  const parsedTables = [...docs.values()].map((d) => ({
    d,
    tables: collectTables(d.tokens, d.headings).map(({ tb, heading }) => {
      const headers = tb.header.map((c) => plainOf(c.tokens).replace(/\[[^\]]*\]/g, '').trim());
      const nameCol = headers.findIndex((h) => NAME_COL_RE.test(h));
      let linkCol = nameCol >= 0 ? headers.findIndex((h, i) => i !== nameCol && LINK_COL_RE.test(h)) : -1;
      if (nameCol >= 0 && linkCol < 0) linkCol = inferLinkCol(tb, nameCol);
      return { tb, heading, nameCol, linkCol };
    }),
  }));

  for (const { d, tables } of parsedTables) {
    for (const { tb, nameCol, linkCol } of tables) {
      if (nameCol < 0 || linkCol < 0) continue;
      let prev: Target | null = null;
      for (const r of tb.rows) {
        const nameCell = r[nameCol];
        const linkCell = r[linkCol];
        if (!nameCell || !linkCell) continue;
        const t = cellTarget(baseVault, linkCell, d.path, prev);
        if (!t) { prev = null; continue; }
        prev = t;
        for (const n of extractTableNames(plainOf(nameCell.tokens))) addName(n, t);
      }
    }
  }

  // 3. 合集/群像文档里的无外链名单表，链接到对应小节
  for (const { d, tables } of parsedTables) {
    if (!d.name.startsWith('_') && !COLLECTION_TYPE_RE.test(d.type ?? '')) continue;
    for (const { tb, heading, nameCol, linkCol } of tables) {
      if (nameCol < 0 || linkCol >= 0) continue;
      const target: Target = heading ? { path: d.path, heading } : { path: d.path };
      for (const r of tb.rows) {
        const nameCell = r[nameCol];
        if (!nameCell) continue;
        for (const n of extractTableNames(plainOf(nameCell.tokens))) addName(n, target);
      }
    }
  }

  // 4. 补入无冲突的“·”首段简称（如“马库斯·德特罗特” → “马库斯”）
  for (const [short, target] of shortCandidates) {
    if (target && !names.has(short)) names.set(short, target);
  }

  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const sorted = [...names.keys()].sort((a, b) => b.length - a.length);
  baseVault.nameRe = sorted.length ? new RegExp(sorted.map(esc).join('|'), 'g') : null;
  return baseVault;
}

export interface Target { path: string; heading?: Heading; /** 写了标题但没找到 */ missingHeading?: string }

const normPath = (parts: string[]) => {
  const out: string[] = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
};
const loose = (s: string) => s.replace(/[\s*`_~、，,.。:：（）()「」“”"'\-—]/g, '').toLowerCase();

/** 找文件：完整路径 → 相对当前文件 → 路径结尾 → 文件名（重名时挑离当前文件近的） */
export function resolvePath(v: Vault, ref: string, from?: string): string | null {
  let r = ref.trim().replace(/\\/g, '/');
  try { r = decodeURI(r); } catch { /* 原样 */ }
  if (!r) return null;
  const tryExt = (p: string) => [p, p + '.md'].find((x) => v.files.has(x));
  const rel = from != null ? normPath([...dirName(from).split('/'), ...r.split('/')]) : null;
  const hit = tryExt(normPath(r.split('/'))) ?? (rel != null ? tryExt(rel) : undefined);
  if (hit) return hit;
  const tail = [...v.files.keys()].filter((p) => p.endsWith('/' + r) || p.endsWith('/' + r + '.md'));
  if (tail.length) return nearest(tail, from);
  const same = v.byName.get(baseName(r.endsWith('.md') ? r : r + '.md').toLowerCase()) ?? v.byName.get(r.toLowerCase());
  return same?.length ? nearest(same, from) : null;
}
function nearest(paths: string[], from?: string): string {
  if (paths.length === 1 || from == null) return paths[0];
  const d = dirName(from);
  const score = (p: string) => { const a = dirName(p).split('/'), b = d.split('/'); let i = 0; while (i < a.length && a[i] === b[i]) i++; return i * 100 - a.length; };
  return [...paths].sort((a, b) => score(b) - score(a))[0];
}

/** 标题：原文 → 去标点空格比 → 前缀 */
export function findHeading(doc: Doc, h: string): Heading | undefined {
  const t = h.trim().replace(/^#+\s*/, '');
  return doc.headings.find((x) => x.text === t || x.id === t)
    ?? doc.headings.find((x) => loose(x.text) === loose(t))
    ?? doc.headings.find((x) => loose(x.text).startsWith(loose(t)) && loose(t).length >= 2);
}

export function resolveLink(v: Vault, target: string, heading: string | undefined, from?: string): Target | null {
  const path = target ? resolvePath(v, target, from) : from;
  if (!path) return null;
  if (!heading) return { path };
  const doc = v.docs.get(path);
  const h = doc && findHeading(doc, heading);
  return h ? { path, heading: h } : { path, missingHeading: heading };
}

/** [文字](地址) 的地址：外链返回 null */
export function resolveHref(v: Vault, href: string, from: string): Target | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return null;
  const [p, h] = href.split('#');
  let heading: string | undefined;
  try { heading = h ? decodeURIComponent(h) : undefined; } catch { heading = h; }
  return resolveLink(v, p, heading, from);
}

/** 行内代码看着像文件路径（`设定/世界.md`、`世界.md`），找得到就当链接 */
export function resolveCode(v: Vault, code: string, from: string): Target | null {
  if (!/\.(md|markdown|txt|png|jpe?g|gif|webp|pdf)$/i.test(code) || /\s{2,}|[*?<>]/.test(code)) return null;
  const path = resolvePath(v, code, from);
  return path ? { path } : null;
}

// ---------------- 节 ----------------

/** 某个标题下面的那一节：到下一个同级或更高级的标题为止 */
export function sectionTokens(doc: Doc, h: Heading): Token[] {
  const next = doc.headings.find((x) => x.at > h.at && x.level <= h.level);
  return doc.tokens.slice(h.at, next ? next.at : undefined);
}

/** 同级的上一节 / 下一节（同一个上级标题下面的） */
export function siblings(doc: Doc, h: Heading): { prev?: Heading; next?: Heading } {
  const parent = [...doc.headings].reverse().find((x) => x.at < h.at && x.level < h.level);
  const end = parent ? doc.headings.find((x) => x.at > parent.at && x.level <= parent.level) : undefined;
  const same = doc.headings.filter((x) => x.level === h.level && (!parent || x.at > parent.at) && (!end || x.at < end.at));
  const i = same.indexOf(h);
  return { prev: same[i - 1], next: same[i + 1] };
}

/** 悬停预览的内容：指到标题就是那一节；否则是开头到第二个二级标题之前（人物卡正好是「速览」），最多 40 块 */
export function previewTokens(doc: Doc, h?: Heading): Token[] {
  if (h) return sectionTokens(doc, h).slice(0, 40);
  const h2 = doc.headings.filter((x) => x.level === 2);
  const end = h2[1]?.at ?? doc.tokens.length;
  return doc.tokens.slice(0, Math.min(end, 40));
}

// ---------------- 搜索 ----------------

export interface Hit {
  kind: 'file' | 'heading' | 'text';
  path: string;
  heading?: Heading;
  /** 显示用的那一行（正文命中时） */
  line?: string;
  score: number;
}

/** 文件名、别名、标题、正文一起搜；空格分开的几个词都要命中。中文不分词，直接子串 */
export function search(v: Vault, q: string, limit = 60): Hit[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const all = (s: string) => { const l = s.toLowerCase(); return words.every((w) => l.includes(w)); };
  const hits: Hit[] = [];
  for (const [path, f] of v.files) {
    const doc = v.docs.get(path);
    const names = [baseName(path), ...(doc ? [doc.title, ...doc.aliases] : [])];
    const nm = names.find(all);
    if (nm) hits.push({ kind: 'file', path, score: 1000 - path.length + (nm.toLowerCase() === q.toLowerCase() ? 500 : 0) + (f.text != null ? 50 : 0) });
    if (!doc) continue;
    for (const h of doc.headings) if (all(h.text)) hits.push({ kind: 'heading', path, heading: h, score: 500 - h.level * 10 - h.text.length / 10 });
    let n = 0;
    for (const line of doc.plain.split('\n')) {
      if (n >= 3) break;
      if (all(line)) { hits.push({ kind: 'text', path, line: snippet(line, words[0]), heading: headingOfLine(doc, line), score: 100 - n }); n++; }
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

function snippet(line: string, w: string): string {
  const i = line.toLowerCase().indexOf(w);
  const a = Math.max(0, i - 24);
  return (a > 0 ? '…' : '') + line.slice(a, a + 90).trim() + (line.length > a + 90 ? '…' : '');
}

/** 正文那一行落在哪个标题下面（大致：按 token 找第一块包含这行字的） */
function headingOfLine(doc: Doc, line: string): Heading | undefined {
  const key = line.slice(0, 30);
  const at = doc.tokens.findIndex((t) => t.type !== 'heading' && t.raw.replace(/[*_`[\]>|#-]/g, '').includes(key.replace(/[*_`[\]>|#-]/g, '').slice(0, 12)));
  if (at < 0) return undefined;
  return [...doc.headings].reverse().find((h) => h.at <= at);
}

// ---------------- 目录树 ----------------

export interface TreeNode { name: string; path: string; dir: boolean; children: TreeNode[] }

/** 目录在前、文件在后；都按自然顺序（第2次 排在 第10次 前面） */
export function buildTree(paths: string[]): TreeNode {
  const root: TreeNode = { name: '', path: '', dir: true, children: [] };
  for (const p of paths) {
    let cur = root;
    const parts = p.split('/');
    parts.forEach((name, i) => {
      const path = parts.slice(0, i + 1).join('/');
      const dir = i < parts.length - 1;
      let n = cur.children.find((c) => c.name === name && c.dir === dir);
      if (!n) { n = { name, path, dir, children: [] }; cur.children.push(n); }
      cur = n;
    });
  }
  const coll = new Intl.Collator('zh-CN', { numeric: true });
  const sort = (n: TreeNode) => { n.children.sort((a, b) => (a.dir === b.dir ? coll.compare(a.name, b.name) : a.dir ? -1 : 1)); n.children.forEach(sort); };
  sort(root);
  return root;
}

/** 方括号里的短标记：[建议]、[待裁定]、[已演]（不是链接的那种） */
export const MARK_RE = /\[([^\[\]\s()（）]{1,6})\](?![(\[:])/g;
