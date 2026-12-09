/**
 * 备团资料的 Markdown 渲染：把 marked 的 token 画成 React 元素（不插 HTML，资料里的 <script> 之类只当文字显示）。
 *
 * 多出来的几样：
 * - [[双链]]、相对路径的链接、写成行内代码的文件路径（`设定/世界.md`）都变成站内链接；找不到的标成虚线；
 * - 人物、地点的名字在正文里出现就自动加链接（资料夹设置里能关）；
 * - `[建议]`、`[待裁定]` 这类方括号短标记画成小标签；
 * - `> [!note]` 画成说明框，普通引用块画成「念白」；
 * - 标题带 id，大纲和 [[文件#标题]] 能跳过来。
 */
import { Fragment, type ReactNode, type MouseEvent } from 'react';
import type { Token, Tokens } from 'marked';
import { MARK_RE, plainOf, resolveCode, resolveHref, resolveLink, isImage, type Doc, type Target, type Vault, type WikiToken } from '../../src/notes';

export interface MdCtx {
  vault: Vault;
  doc: Doc;
  /** 点链接：newTab = 按着 Ctrl / 中键 */
  open(t: Target, newTab: boolean): void;
  /** 鼠标停到站内链接上（预览）；离开时 t = null */
  hover(t: Target | null, el: HTMLElement | null): void;
  url(path: string): string | null;
  /** 标题 id 前缀（同一页面画好几份文档时防重复：预览窗用） */
  idPrefix?: string;
}

const MARK_TONE: Record<string, string> = { 建议: 'warn', 待裁定: 'danger', 待定: 'danger', 已演: 'good', TODO: 'danger' };

export const headingDomId = (prefix: string | undefined, id: string) => (prefix ?? 'h') + ':' + id;

export function Markdown({ tokens, ctx }: { tokens: Token[]; ctx: MdCtx }) {
  // 标题 id 按顺序发：tokens 可能是整篇的一段（只看这一节、预览）
  return <>{blocks(tokens, ctx)}</>;
}

function blocks(ts: Token[], c: MdCtx): ReactNode[] {
  return ts.map((t, i) => <Fragment key={i}>{block(t, c)}</Fragment>);
}

function block(t: Token, c: MdCtx): ReactNode {
  switch (t.type) {
    case 'space': case 'def': return null;
    case 'heading': {
      const h = t as Tokens.Heading;
      const txt = plainOf(h.tokens).trim();
      const hd = c.doc.headings.find((x) => x.text === txt && c.doc.tokens[x.at] === t) ?? c.doc.headings.find((x) => x.text === txt);
      const Tag = `h${Math.min(6, h.depth)}` as 'h1';
      return <Tag id={hd ? headingDomId(c.idPrefix, hd.id) : undefined} className="nt-h">{inline(h.tokens, c)}</Tag>;
    }
    case 'paragraph': return <p>{inline((t as Tokens.Paragraph).tokens, c)}</p>;
    case 'text': return (t as Tokens.Text).tokens ? <>{inline((t as Tokens.Text).tokens, c)}</> : (t as Tokens.Text).text;
    case 'hr': return <hr />;
    case 'code': {
      const k = t as Tokens.Code;
      return <pre className="nt-code"><code>{k.text}</code></pre>;
    }
    case 'blockquote': return quote(t as Tokens.Blockquote, c);
    case 'list': {
      const l = t as Tokens.List;
      const items = l.items.map((it, i) => (
        <li key={i} className={it.task ? 'task' : undefined}>
          {it.task && <input type="checkbox" checked={!!it.checked} readOnly disabled />}
          {blocks(it.tokens, c)}
        </li>
      ));
      return l.ordered ? <ol start={typeof l.start === 'number' && l.start !== 1 ? l.start : undefined}>{items}</ol> : <ul>{items}</ul>;
    }
    case 'table': {
      const tb = t as Tokens.Table;
      const al = (a: string | null) => (a ? { textAlign: a as 'left' } : undefined);
      return (
        <div className="nt-table">
          <table>
            <thead><tr>{tb.header.map((h, i) => <th key={i} style={al(tb.align[i])}>{inline(h.tokens, c)}</th>)}</tr></thead>
            <tbody>{tb.rows.map((r, i) => <tr key={i}>{r.map((cell, j) => <td key={j} style={al(tb.align[j])}>{inline(cell.tokens, c)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
    }
    case 'html': return <p className="nt-raw">{(t as Tokens.HTML).text}</p>;
    default: return 'tokens' in t && t.tokens ? <>{inline(t.tokens, c)}</> : 'text' in t ? String((t as { text: string }).text) : null;
  }
}

/** 引用块：`[!note] 标题` 开头的是说明框，其余当念白 */
function quote(q: Tokens.Blockquote, c: MdCtx): ReactNode {
  const first = q.tokens[0];
  if (first?.type === 'paragraph') {
    const p = first as Tokens.Paragraph;
    const t0 = p.tokens[0];
    const m = t0?.type === 'text' && (t0 as Tokens.Text).text.match(/^\[!([A-Za-z一-龥]+)\][+-]?[ \t]*([^\n]*)/);
    if (m) {
      const restText = (t0 as Tokens.Text).text.slice(m[0].length).replace(/^\n/, '');
      let rest = p.tokens.slice(1);
      if (rest[0]?.type === 'br' && !restText) rest = rest.slice(1);
      const head: Token[] = restText ? [{ ...t0, text: restText, raw: restText } as Tokens.Text, ...rest] : rest;
      const kind = m[1].toLowerCase();
      const label = m[2] || CALLOUT[kind] || m[1];
      return (
        <aside className={'nt-callout ' + (CALLOUT_TONE[kind] ?? '')}>
          <div className="nt-callout-t">{label}</div>
          {head.length > 0 && <p>{inline(head, c)}</p>}
          {blocks(q.tokens.slice(1), c)}
        </aside>
      );
    }
  }
  return <blockquote className="nt-quote">{blocks(q.tokens, c)}</blockquote>;
}
const CALLOUT: Record<string, string> = { note: '说明', info: '说明', tip: '提示', hint: '提示', warning: '注意', caution: '注意', danger: '危险', important: '重要', todo: '待办', question: '问题', quote: '引文', example: '例子', abstract: '摘要', summary: '摘要' };
const CALLOUT_TONE: Record<string, string> = { warning: 'warn', caution: 'warn', danger: 'danger', important: 'warn', todo: 'warn', question: 'warn' };

function inline(ts: Token[] | undefined, c: MdCtx): ReactNode[] {
  if (!ts) return [];
  return ts.map((t, i) => <Fragment key={i}>{span(t, c)}</Fragment>);
}

function span(t: Token, c: MdCtx): ReactNode {
  switch (t.type) {
    case 'text': case 'escape': {
      const x = t as Tokens.Text;
      return x.tokens ? <>{inline(x.tokens, c)}</> : leaf(x.text, c);
    }
    case 'strong': return <strong>{inline((t as Tokens.Strong).tokens, c)}</strong>;
    case 'em': return <em>{inline((t as Tokens.Em).tokens, c)}</em>;
    case 'del': return <del>{inline((t as Tokens.Del).tokens, c)}</del>;
    case 'br': return <br />;
    case 'codespan': {
      const code = (t as Tokens.Codespan).text;
      const target = resolveCode(c.vault, code, c.doc.path);
      return target ? <NoteLink t={target} c={c}><code>{code}</code></NoteLink> : <code>{code}</code>;
    }
    case 'link': {
      const l = t as Tokens.Link;
      const target = resolveHref(c.vault, l.href, c.doc.path);
      if (target) return <NoteLink t={target} c={c}>{inline(l.tokens, c)}</NoteLink>;
      if (/^https?:/i.test(l.href)) return <a href={l.href} target="_blank" rel="noopener noreferrer">{inline(l.tokens, c)}</a>;
      return <span className="nt-link missing" title={`未找到目标：${l.href}`}>{inline(l.tokens, c)}</span>;
    }
    case 'image': {
      const im = t as Tokens.Image;
      const target = resolveHref(c.vault, im.href, c.doc.path);
      const src = target ? c.url(target.path) : /^https?:/i.test(im.href) ? im.href : null;
      return src ? <img className="nt-img" src={src} alt={im.text} title={im.title ?? undefined} /> : <span className="nt-link missing">［图片：{im.text || im.href}］</span>;
    }
    case 'wikilink': {
      const w = t as unknown as WikiToken;
      const target = resolveLink(c.vault, w.target, w.heading, c.doc.path);
      const label = w.label ?? (w.heading ? (w.target ? `${w.target} › ${w.heading}` : w.heading) : w.target);
      if (w.embed && target && isImage(target.path)) { const u = c.url(target.path); if (u) return <img className="nt-img" src={u} alt={label} />; }
      if (!target) return <span className="nt-link missing" title="资料库中未找到该文件">{label}</span>;
      return <NoteLink t={target} c={c}>{label}</NoteLink>;
    }
    case 'html': return (t as Tokens.HTML).text.match(/^<br\s*\/?>$/i) ? <br /> : (t as Tokens.HTML).text;
    default: return 'text' in t ? leaf(String((t as { text: string }).text), c) : null;
  }
}

/** 纯文字：认方括号标记、人物地点名 */
function leaf(s: string, c: MdCtx): ReactNode {
  const out: ReactNode[] = [];
  let last = 0;
  const marks = [...s.matchAll(MARK_RE)];
  for (const m of marks) {
    if (m.index! > last) out.push(...names(s.slice(last, m.index), c, out.length));
    out.push(<span key={'m' + out.length} className={'nt-mark ' + (MARK_TONE[m[1]] ?? '')}>{m[1]}</span>);
    last = m.index! + m[0].length;
  }
  if (last < s.length) out.push(...names(s.slice(last), c, out.length));
  return out.length === 1 && typeof out[0] === 'string' ? out[0] : <>{out}</>;
}

function names(s: string, c: MdCtx, k: number): ReactNode[] {
  const re = c.vault.nameRe;
  if (!re || !s) return [s];
  const out: ReactNode[] = [];
  let last = 0;
  re.lastIndex = 0;
  for (const m of s.matchAll(re)) {
    const target = c.vault.names.get(m[0]);
    if (!target || target.path === c.doc.path) continue;
    if (m.index! > last) out.push(s.slice(last, m.index));
    out.push(<NoteLink key={'n' + k + '-' + m.index} t={target} c={c} auto>{m[0]}</NoteLink>);
    last = m.index! + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

function NoteLink({ t, c, auto, children }: { t: Target; c: MdCtx; auto?: boolean; children: ReactNode }) {
  const click = (e: MouseEvent) => { e.preventDefault(); c.hover(null, null); c.open(t, e.ctrlKey || e.metaKey || e.button === 1); };
  return (
    <a
      href="#" className={'nt-link' + (auto ? ' auto' : '') + (t.missingHeading ? ' partial' : '')}
      title={t.missingHeading ? `未找到「${t.missingHeading}」章节，将打开完整文件` : undefined}
      onClick={click} onAuxClick={(e) => { if (e.button === 1) click(e); }}
      onMouseEnter={(e) => c.hover(t, e.currentTarget)} onMouseLeave={() => c.hover(null, null)}
    >{children}</a>
  );
}
