// 「看请求 / 返回」面板真的能渲染出内容（不是只有类型对）
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AiTrace } from '../../app/components/AiTrace';
import type { ChatMsg, TraceRound } from '../../src/factory/ai';

const initial: ChatMsg[] = [
  { role: 'system', content: '速览版说明书' },
  { role: 'user', content: '## 例子\n{"X":{}}' },
  { role: 'user', content: '任务：写一条' },
];

const rounds: TraceRound[] = [
  {
    n: 1, via: 'tools', sent: initial,
    reply: { content: '', toolCalls: [{ id: 'c1', name: 'node', args: { q: 'zone' } }] },
    appended: [
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'node', args: { q: 'zone' } }] },
      { role: 'tool', toolCallId: 'c1', content: '区域的定义：enter / turnStart' },
    ],
  },
  {
    n: 2, via: 'text', sent: [...initial, { role: 'user', content: '查询结果' }],
    reply: { content: '{"ok":true}', toolCalls: [] },
    appended: [],
    note: '接口不认 tools：400',
  },
];

const html = renderToStaticMarkup(createElement(AiTrace, { initial, rounds }));

describe('看请求 / 返回', () => {
  it('开跑前的对话摊开，带字数', () => {
    expect(html).toContain('开跑前要发出去的');
    expect(html).toContain('3 条');
    expect(html).toContain('说明书（system）');
    expect(html).toContain('速览版说明书');
  });

  it('每一轮：通道、回复、函数调用、我们加的', () => {
    expect(html).toContain('第 1 轮');
    expect(html).toContain('函数调用');
    expect(html).toContain('文字协议');
    expect(html).toContain('node');
    expect(html).toContain('区域的定义');
    expect(html).toContain('查询结果（tool）');
    expect(html).toContain('接口不认 tools');
  });

  it('还没跑时说明先看这段', () => {
    const empty = renderToStaticMarkup(createElement(AiTrace, { initial, rounds: [] }));
    expect(empty).toContain('还没跑');
  });
});
