import { describe, expect, it } from 'vitest';
import { atrSeries, runV2, smaSeries } from './v2.js';
import type { Bar } from './v2.js';

const DAY = 86_400_000;
const mk = (n: number, f: (i: number) => number): Bar[] =>
  Array.from({ length: n }, (_, i) => {
    const c = f(i);
    return { time: i * DAY, open: c, high: c * 1.01, low: c * 0.99, close: c };
  });

describe('indicators', () => {
  it('sma and atr warm up then produce values', () => {
    expect(smaSeries([1, 2, 3, 4], 2)).toEqual([null, 1.5, 2.5, 3.5]);
    const a = atrSeries(mk(30, () => 100), 14);
    expect(a[12]).toBeNull();
    expect(a[13]).toBeCloseTo(2, 6);
  });
});

describe('runV2', () => {
  it('stays in cash (flat equity) when the benchmark is in a downtrend', () => {
    const bench = mk(300, (i) => 1000 - i);
    const alt = mk(300, (i) => 100 + i * 0.1);
    const r = runV2({ bars: new Map([['btc', bench], ['alt', alt]]), benchmark: 'btc' });
    expect(r.trades.length).toBe(0);
    expect(r.totalReturn).toBe(0);
  });

  it('makes money riding a strong outperformer in a bull benchmark, net of fees', () => {
    const bench = mk(300, (i) => 100 * 1.003 ** i);
    const alt = mk(300, (i) => 100 * 1.01 ** i);
    const r = runV2({ bars: new Map([['btc', bench], ['alt', alt]]), benchmark: 'btc' });
    expect(r.totalReturn).toBeGreaterThan(0);
    expect(r.maxDrawdown).toBeLessThan(0.05);
  });
});

import { decideV2 } from './v2.js';

describe('decideV2', () => {
  it('matches the backtest rules: bull benchmark + strong alt => holds the alt; downtrend => cash', () => {
    const bench = mk(300, (i) => 100 * 1.003 ** i);
    const alt = mk(300, (i) => 100 * 1.01 ** i);
    const flat = mk(300, () => 100);
    const up = decideV2(new Map([['btc', bench], ['alt', alt], ['flat', flat]]), 'btc');
    expect(up.tradeable).toBe(true);
    expect(up.target).toContain('alt');
    expect(up.target).not.toContain('flat');
    const entry = up.ranked.find((r) => r.symbol === 'alt');
    expect(entry && entry.stop < entry.close).toBe(true);
    const down = decideV2(new Map([['btc', mk(300, (i) => 1000 - i)], ['alt', alt]]), 'btc');
    expect(down.tradeable).toBe(false);
    expect(down.target).toEqual([]);
  });
});
