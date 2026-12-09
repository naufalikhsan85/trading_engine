import { describe, expect, it } from 'vitest';
import { aboveEma, relativeStrength, timeSeriesMomentum } from './signals.js';
import type { Kline } from '../shared/types/exchange.js';

function mkKlines(closeSeq: number[], startTime = 0, step = 3_600_000): Kline[] {
  return closeSeq.map((c, i) => ({
    openTime: startTime + i * step,
    open: String(i === 0 ? c : closeSeq[i - 1]),
    high: String(c + 1),
    low: String(c - 1),
    close: String(c),
    volume: '1',
    closeTime: startTime + i * step + step - 1,
  }));
}

describe('timeSeriesMomentum', () => {
  it('is the lookback return and null during warmup', () => {
    const klines = mkKlines([100, 110, 121]);
    const mom = timeSeriesMomentum(klines, 2);
    expect(mom[0]).toBeNull();
    expect(mom[1]).toBeNull();
    expect(mom[2]).toBeCloseTo(0.21, 9); // (121-100)/100
  });
});

describe('aboveEma', () => {
  it('flags whether close is above its EMA', () => {
    const rising = mkKlines(Array.from({ length: 20 }, (_, i) => 100 + i));
    const out = aboveEma(rising, 5);
    expect(out[out.length - 1]).toBe(true); // a rising series sits above its own EMA
  });
});

describe('relativeStrength', () => {
  it('is positive when the asset outperforms the benchmark over the lookback', () => {
    const asset = mkKlines([100, 100, 120]); // +20%
    const benchmark = mkKlines([100, 100, 110]); // +10%
    const rs = relativeStrength(asset, benchmark, 2);
    expect(rs[2]).toBeCloseTo(0.2 - 0.1, 9);
  });

  it('is negative when the asset underperforms', () => {
    const asset = mkKlines([100, 100, 105]); // +5%
    const benchmark = mkKlines([100, 100, 115]); // +15%
    expect(relativeStrength(asset, benchmark, 2)[2]!).toBeLessThan(0);
  });

  it('null during warmup', () => {
    const asset = mkKlines([100, 110]);
    const benchmark = mkKlines([100, 110]);
    expect(relativeStrength(asset, benchmark, 5)[1]).toBeNull();
  });
});
