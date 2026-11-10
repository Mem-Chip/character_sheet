// 「看请求 / 返回」：每轮发出去什么、模型回什么、我们往对话里加了什么，都要能拿出来给用户看
import { describe, expect, it } from 'vitest';
import { datafy, datafyMessages, ToolsUnsupported, type Chat, type ChatMsg, type ToolCall, type TraceRound } from '../../src/factory/ai';

const req = (q: string) => JSON.stringify({ lookup: [{ tool: 'node', q }] });
const base = {
  spec: '速览',
  examples: '{"K":{}}',
  task: '写一条',
  check: () => [] as string[],
};

/** 按剧本回答的假模型（文字协议） */
function text(replies: string[]): Chat {
  let i = 0;
  return (async () => {
    const r = replies[i++];
    if (r === undefined) throw new Error('剧本用完了');
    return r;
  }) as Chat;
}

describe('请求 / 返回的记录', () => {
  it('开跑前那段对话：说明书、例子、任务', () => {
    const msgs = datafyMessages({ spec: '说明书', examples: '{"A":1}', task: '任务' });
    expect(msgs.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(msgs[0].content).toBe('说明书');
    expect(msgs[1].content).toContain('{"A":1}');
    expect(msgs[3].content).toBe('任务');
    // 改一版时带上上一版和修改意见
    const revise = datafyMessages({ spec: 's', examples: '', task: 't', previous: { a: 1 }, feedback: '改成附赠动作' });
    expect(revise[revise.length - 1].content).toContain('上一版');
    expect(revise[revise.length - 1].content).toContain('改成附赠动作');
  });

  it('文字协议：第一轮记下查询请求和查回来的结果，第二轮记下答卷', async () => {
    const rounds: TraceRound[] = [];
    const r = await datafy({
      ...base, chat: text([req('zone'), '{"ok":true}']),
      lookup: { run: async () => '区域的定义' },
      onTrace: (t) => rounds.push(t),
    });
    expect(r.answer).toEqual({ ok: true });
    expect(rounds).toHaveLength(2);
    expect(rounds[0]).toMatchObject({ n: 1, via: 'text' });
    expect(rounds[0].note).toBeUndefined();
    expect(rounds[0].reply).toEqual({ content: req('zone'), toolCalls: [] });
    // 这一轮发出去的是「说明书 + 例子 + 任务」
    expect(rounds[0].sent.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    // 我们追加的：助手原话 + 查询结果
    expect(rounds[0].appended.map((m) => m.role)).toEqual(['assistant', 'user']);
    expect(rounds[0].appended[1].content).toContain('区域的定义');
    // 第二轮发出去的对话里带着上一轮的查询结果
    expect(rounds[1].sent.some((m) => m.content.includes('区域的定义'))).toBe(true);
    expect(rounds[1].appended).toEqual([]);
  });

  it('函数调用：记下 tool_calls、tool 回执和通道', async () => {
    const rounds: TraceRound[] = [];
    const calls: ToolCall[] = [{ id: 'c1', name: 'node', args: { q: 'zone' } }];
    let i = 0;
    const chat = (async () => '') as Chat;
    chat.tools = async () => {
      i++;
      return i === 1 ? { content: '', toolCalls: calls } : { content: '{"ok":true}', toolCalls: [] };
    };
    await datafy({ ...base, chat, lookup: { run: async () => '区域的定义' }, onTrace: (t) => rounds.push(t) });
    expect(rounds[0].via).toBe('tools');
    expect(rounds[0].reply.toolCalls).toEqual(calls);
    expect(rounds[0].appended.map((m) => m.role)).toEqual(['assistant', 'tool']);
    expect(rounds[0].appended[1]).toMatchObject({ role: 'tool', toolCallId: 'c1' });
  });

  it('接口不认 tools 的那一轮也留得下（带一句说明）', async () => {
    const rounds: TraceRound[] = [];
    const chat = text(['{"ok":true}']);
    let n = 0;
    chat.tools = async () => { n++; throw new ToolsUnsupported('这个接口不支持函数调用'); };
    const r = await datafy({ ...base, chat, lookup: { run: async () => '结果' }, onTrace: (t) => rounds.push(t) });
    expect(r.answer).toEqual({ ok: true });
    expect(n).toBe(1);
    expect(rounds[0].via).toBe('tools');
    expect(rounds[0].note).toContain('不认 tools');
    expect(rounds[0].appended[0].content).toContain('这个接口不支持函数调用');
    expect(rounds[1].via).toBe('text');
  });

  it('检查没过的轮次也记下改稿提示', async () => {
    const rounds: TraceRound[] = [];
    let n = 0;
    await datafy({
      ...base, maxFix: 1,
      chat: text(['{"bad":1}', '{"ok":true}']),
      check: (a) => { n++; return (a as { ok?: boolean }).ok ? [] : ['少了持续时间']; },
      onTrace: (t) => rounds.push(t),
    });
    expect(n).toBe(2);
    expect(rounds[0].appended.map((m) => m.role)).toEqual(['assistant', 'user']);
    expect(rounds[0].appended[1].content).toContain('少了持续时间');
    expect(rounds[1].sent.some((m: ChatMsg) => m.content.includes('少了持续时间'))).toBe(true);
  });
});
