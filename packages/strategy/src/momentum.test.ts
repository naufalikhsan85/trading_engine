import { describe, expect, it } from 'vitest';
import { pctReturn, realizedVol, sma } from './features.js';
import { DEFAULT_PARAMS, selectMomentum } from './momentum.js';

const ramp = (n: number, start: number, step: number) => Array.from({ length: n }, (_, i) => start + i * step);

describe('features', () => {
  it('computes return, sma and vol', () => {
    expect(pctReturn([100, 110], 1)).toBeCloseTo(0.1);
    expect(pctReturn([100], 1)).toBeNull();
    expect(sma([1, 2, 3, 4], 2)).toBe(3.5);
    expect(realizedVol([100, 100, 100, 100], 3)).toBe(0);
  });
});

describe('selectMomentum', () => {
  const p = { ...DEFAULT_PARAMS, topK: 2 };

  it('ranks by lookback return and respects topK', () => {
    const m = new Map<string, number[]>([
      ['BTCUSDT', ramp(150, 100, 1)],
      ['AAAUSDT', ramp(150, 100, 3)],
      ['BBBUSDT', ramp(150, 100, 2)],
      ['CCCUSDT', ramp(150, 100, 0.5)],
    ]);
    const r = selectMomentum(m, 'BTCUSDT', p);
    expect(r.regimeOn).toBe(true);
    expect(r.picks.map((x) => x.symbol)).toEqual(['AAAUSDT', 'BBBUSDT']);
  });

  it('holds nothing when the benchmark is below its SMA', () => {
    const m = new Map<string, number[]>([
      ['BTCUSDT', ramp(150, 300, -1)],
      ['AAAUSDT', ramp(150, 100, 3)],
    ]);
    const r = selectMomentum(m, 'BTCUSDT', p);
    expect(r.regimeOn).toBe(false);
    expect(r.picks).toEqual([]);
  });

  it('drops negative-momentum assets and short histories', () => {
    const m = new Map<string, number[]>([
      ['BTCUSDT', ramp(150, 100, 1)],
      ['DOWNUSDT', ramp(150, 300, -1)],
      ['NEWUSDT', ramp(20, 100, 5)],
    ]);
    expect(selectMomentum(m, 'BTCUSDT', p).picks.map((x) => x.symbol)).toEqual(['BTCUSDT']);
  });
});
