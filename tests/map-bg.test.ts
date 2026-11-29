/**
 * 地图底图：旧存档的单张底图（bg）升级成底图列表（bgs）。
 */
import { describe, expect, it } from 'vitest';
import { upgradeMap, type MapState } from '../server/encounters';

const base = (): MapState => ({ grid: { size: 50, ox: 0, oy: 0, cols: 30, rows: 20, show: true }, bgs: [], strokes: [], tokens: {}, shapes: [], trail: null });

describe('upgradeMap', () => {
  it('旧的单张底图变成摆在 0,0 的一张，格子盖住它', () => {
    const m = upgradeMap({ ...base(), bgs: undefined as unknown as MapState['bgs'], bg: { img: 'abc', w: 1020, h: 480 } });
    expect(m.bgs).toEqual([{ id: 'abc', x: 0, y: 0, w: 1020, h: 480 }]);
    expect('bg' in m).toBe(false);
    expect(m.grid.cols).toBe(21);
    expect(m.grid.rows).toBe(10);
  });
  it('没底图的旧存档：bgs 是空的，格子不动', () => {
    const m = upgradeMap({ ...base(), bgs: undefined as unknown as MapState['bgs'], bg: null });
    expect(m.bgs).toEqual([]);
    expect(m.grid.cols).toBe(30);
  });
  it('新存档原样不动', () => {
    const m0 = { ...base(), bgs: [{ id: 'x', x: 10, y: 20, w: 100, h: 50 }] };
    expect(upgradeMap(structuredClone(m0))).toEqual(m0);
  });
});
