/**
 * 「看请求 / 返回」：把这次发给模型的对话、每一轮的回复、我们自己加回去的内容摊开给人看。
 * 全在浏览器里（密钥和请求都不经过服务器），用途就是出问题时能看清到底发了什么、回了什么。
 */
import type { ChatMsg, TraceRound } from '../../src/factory/ai';
import { Tag } from './ui';

const ROLE_LABEL: Record<ChatMsg['role'], string> = {
  system: '说明书（system）',
  user: '用户消息（user）',
  assistant: '助手消息（assistant）',
  tool: '查询结果（tool）',
};

const chars = (msgs: ChatMsg[]) => msgs.reduce((n, m) => n + m.content.length, 0);

function Msg(p: { m: ChatMsg }) {
  const calls = p.m.toolCalls?.length ? ` · 调用 ${p.m.toolCalls.map((c) => c.name).join('、')}` : '';
  return (
    <details className="trace-msg">
      <summary className="small">{`${ROLE_LABEL[p.m.role]} · ${p.m.content.length} 字${p.m.toolCallId ? ` · ${p.m.toolCallId}` : ''}${calls}`}</summary>
      {p.m.content ? <pre className="json trace-text">{p.m.content}</pre> : null}
      {p.m.toolCalls?.length ? <pre className="json trace-text">{JSON.stringify(p.m.toolCalls, null, 1)}</pre> : null}
    </details>
  );
}

function copy(text: string) {
  void navigator.clipboard?.writeText(text).catch(() => { /* 老浏览器就算了 */ });
}

/** 摊开给人看：开跑前要发的 + 每一轮（发了什么、回了什么、加了什么） */
export function AiTrace(p: { initial: ChatMsg[]; rounds: TraceRound[] }) {
  return (
    <div className="stack trace" style={{ gap: 8 }}>
      <div className="tiny faint">
        请求和返回都在这个浏览器里（密钥也在本机）。字数按字符算，中文大约 1 字 1 个 token。
      </div>

      <div className="trace-round">
        <div className="row small" style={{ gap: 6, flexWrap: 'wrap' }}>
          <b>开跑前要发出去的</b>
          <span className="muted">{p.initial.length} 条 / {chars(p.initial)} 字</span>
          <span style={{ flex: 1 }} />
          <button className="btn ghost sm" onClick={() => copy(p.initial.map((m) => `### ${ROLE_LABEL[m.role]}\n${m.content}`).join('\n\n'))}>复制</button>
        </div>
        <div className="stack" style={{ gap: 2 }}>{p.initial.map((m, i) => <Msg key={i} m={m} />)}</div>
      </div>

      {p.rounds.map((r) => (
        <div className="trace-round" key={r.n}>
          <div className="row small" style={{ gap: 6, flexWrap: 'wrap' }}>
            <b>第 {r.n} 轮</b>
            <Tag tone={r.via === 'tools' ? 'accent' : undefined}>{r.via === 'tools' ? '函数调用' : '文字协议'}</Tag>
            <span className="muted">发出去 {r.sent.length} 条 / {chars(r.sent)} 字</span>
            <span style={{ flex: 1 }} />
            <button className="btn ghost sm" onClick={() => copy(JSON.stringify({
              round: r.n, via: r.via, sent: r.sent, reply: r.reply, appended: r.appended,
            }, null, 1))}>复制</button>
          </div>
          {r.note && <div className="small dangerline">{r.note}</div>}
          <div className="stack" style={{ gap: 2 }}>
            <Msg m={{ role: 'assistant', content: r.reply.content, toolCalls: r.reply.toolCalls }} />
          </div>
          {r.appended.length > 0 && <>
            <div className="tiny faint">我们加进对话的（下一轮会带上）</div>
            <div className="stack" style={{ gap: 2 }}>{r.appended.map((m, i) => <Msg key={i} m={m} />)}</div>
          </>}
        </div>
      ))}

      {!p.rounds.length && <div className="small muted">还没跑。这是最开始会发出去的内容，第一轮之后这里会多出每轮的回复和查询结果。</div>}
    </div>
  );
}
