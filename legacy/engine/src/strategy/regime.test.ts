import { describe, expect, it } from 'vitest';
import { alignRegimeTo, regimeSeries } from './regime.js';
import type { Kline } from '../shared/types/exchange.js';

function mkKlines(closeSeq: number[]): Kline[] {
  return closeSeq.map((c, i) => ({
    openTime: i * 3_600_000,
    open: String(i === 0 ? c : closeSeq[i - 1]),
    high: String(c + 1),
    low: String(c - 1),
    close: String(c),
    volume: '1',
    closeTime: i * 3_600_000 + 3_599_999,
  }));
}

describe('regimeSeries', () => {
  it('classifies a steady uptrend as BULL', () => {
    const klines = mkKlines(Array.from({ length: 80 }, (_, i) => 100 + i * 2));
    const regimes = regimeSeries(klines, { smaPeriod: 20, adxPeriod: 14, adxTrendThreshold: 20 });
    expect(regimes[regimes.length - 1]).toBe('BULL');
  });

  it('classifies a steady downtrend as BEAR', () => {
    const klines = mkKlines(Array.from({ length: 80 }, (_, i) => 300 - i * 2));
    const regimes = regimeSeries(klines, { smaPeriod: 20, adxPeriod: 14, adxTrendThreshold: 20 });
    expect(regimes[regimes.length - 1]).toBe('BEAR');
  });

  it('classifies a flat/choppy market as SIDEWAYS', () => {
    const klines = mkKlines(Array.from({ length: 80 }, (_, i) => 100 + (i % 2 === 0 ? 0.5 : -0.5)));
    const regimes = regimeSeries(klines, { smaPeriod: 20, adxPeriod: 14, adxTrendThreshold: 25 });
    expect(regimes[regimes.length - 1]).toBe('SIDEWAYS');
  });

  it('returns null during warmup', () => {
    const klines = mkKlines([1, 2, 3]);
    expect(regimeSeries(klines, { smaPeriod: 20, adxPeriod: 14, adxTrendThreshold: 20 })[0]).toBeNull();
  });
});

describe('alignRegimeTo', () => {
  it('maps each target bar to the most recent benchmark regime at or before it', () => {
    const benchmark = mkKlines([1, 2, 3]); // openTimes 0, 3.6M, 7.2M
    const benchmarkRegime = ['BULL', 'BEAR', 'SIDEWAYS'] as const;
    // target bars offset by +1.8M so each falls between benchmark bars
    const target: Kline[] = benchmark.map((k) => ({ ...k, openTime: k.openTime + 1_800_000 }));
    const aligned = alignRegimeTo(target, benchmark, [...benchmarkRegime]);
    expect(aligned).toEqual(['BULL', 'BEAR', 'SIDEWAYS']);
  });

  it('returns null before the first benchmark bar exists', () => {
    const benchmark = mkKlines([1, 2]);
    const target: Kline[] = [{ ...benchmark[0]!, openTime: -1000 }];
    expect(alignRegimeTo(target, benchmark, ['BULL', 'BEAR'])[0]).toBeNull();
  });
});
