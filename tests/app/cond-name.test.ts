import { describe, expect, it } from 'vitest';
import { condName } from '../../app/lib/conditions';

describe('/cond 的状态名缩写', () => {
  it.each([['中毒', '中毒'], ['毒', '中毒'], ['zd', '中毒'], ['poisoned', '中毒'], ['poi', '中毒'], ['倒', '倒地'], ['PRONE', '倒地'], ['exh', '力竭']])('%s → %s', (q, want) => {
    expect(condName(q)).toBe(want);
  });
  it('认不出 / 写空 给提示', () => {
    expect(condName('飞')).toMatchObject({ error: expect.stringContaining('未知状态') });
    expect(condName('')).toMatchObject({ error: expect.any(String) });
  });
});
