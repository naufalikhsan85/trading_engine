import { describe, expect, it } from 'vitest';
import { adx, atr, bollinger, candles, closes, ema, rsi, sma, trueRanges, type Candle } from './indicators.js';
import type { Kline } from '../shared/types/exchange.js';

describe('sma', () => {
  it('returns null during warmup then the simple average', () => {
    const out = sma([1, 2, 3, 4, 5], 3);
    expect(out[0]).toBeNull();
    expect(out[1]).toBeNull();
    expect(out[2]).toBeCloseTo(2, 9); // (1+2+3)/3
    expect(out[3]).toBeCloseTo(3, 9); // (2+3+4)/3
    expect(out[4]).toBeCloseTo(4, 9); // (3+4+5)/3
  });
});

describe('ema', () => {
  it('seeds with SMA then applies the smoothing factor', () => {
    // period 3, k = 2/4 = 0.5. Seed at idx2 = SMA(1,2,3)=2. idx3 = (4-2)*0.5+2 = 3. idx4 = (5-3)*0.5+3 = 4.
    const out = ema([1, 2, 3, 4, 5], 3);
    expect(out[1]).toBeNull();
    expect(out[2]).toBeCloseTo(2, 9);
    expect(out[3]).toBeCloseTo(3, 9);
    expect(out[4]).toBeCloseTo(4, 9);
  });

  it('a constant series equals the constant', () => {
    const out = ema([5, 5, 5, 5, 5], 3);
    expect(out[4]).toBeCloseTo(5, 9);
  });
});

describe('trueRanges / atr', () => {
  const data: Candle[] = [
    { high: 10, low: 8, close: 9 },
    { high: 11, low: 9, close: 10 }, // TR = max(2, |11-9|, |9-9|) = 2
    { high: 12, low: 11, close: 11.5 }, // TR = max(1, |12-10|, |11-10|) = 2
    { high: 11, low: 10, close: 10.5 }, // TR = max(1, |11-11.5|, |10-11.5|) = 1.5
  ];

  it('computes true range with the previous close', () => {
    const tr = trueRanges(data);
    expect(tr[0]).toBeCloseTo(2, 9); // first bar = high-low
    expect(tr[1]).toBeCloseTo(2, 9);
    expect(tr[2]).toBeCloseTo(2, 9);
    expect(tr[3]).toBeCloseTo(1.5, 9);
  });

  it('atr is the Wilder average of true range', () => {
    const out = atr(data, 3);
    expect(out[1]).toBeNull();
    expect(out[2]).toBeCloseTo(2, 9); // seed = (2+2+2)/3
    expect(out[3]).toBeCloseTo((2 * 2 + 1.5) / 3, 9); // (prev*(p-1)+tr)/p
  });
});

describe('adx', () => {
  it('reports a strong trend (high ADX, +DI > -DI) for a steady uptrend', () => {
    const data: Candle[] = Array.from({ length: 40 }, (_, i) => ({
      high: 100 + i + 1,
      low: 100 + i,
      close: 100 + i + 0.5,
    }));
    const out = adx(data, 14);
    const last = out[out.length - 1]!;
    expect(last.adx).not.toBeNull();
    expect(last.plusDi).not.toBeNull();
    expect(last.plusDi!).toBeGreaterThan(last.minusDi!);
    expect(last.adx!).toBeGreaterThan(20); // a clean trend should register as trending
  });

  it('nulls during warmup', () => {
    const data: Candle[] = Array.from({ length: 5 }, () => ({ high: 1, low: 0, close: 0.5 }));
    expect(adx(data, 14)[0]!.adx).toBeNull();
  });
});

describe('rsi', () => {
  it('is 100 when every move is up (no losses)', () => {
    const out = rsi([1, 2, 3, 4, 5, 6], 3);
    expect(out[out.length - 1]).toBeCloseTo(100, 6);
  });

  it('is low (oversold) for a steadily falling series', () => {
    const out = rsi([100, 95, 90, 85, 80, 75, 70], 3);
    expect(out[out.length - 1]!).toBeLessThan(30);
  });

  it('sits near 50 for an alternating series and is null during warmup', () => {
    const out = rsi([100, 101, 100, 101, 100, 101, 100, 101], 4);
    expect(out[0]).toBeNull();
    expect(out[out.length - 1]!).toBeGreaterThan(30);
    expect(out[out.length - 1]!).toBeLessThan(70);
  });
});

describe('bollinger', () => {
  it('centers on the SMA with symmetric bands and flags below-lower-band stretch', () => {
    const values = [10, 12, 14, 8, 20, 6];
    const out = bollinger(values, 3, 2);
    const last = out[out.length - 1]!;
    expect(last.middle).toBeCloseTo((8 + 20 + 6) / 3, 9);
    expect(last.upper).toBeGreaterThan(last.middle);
    expect(last.lower).toBeLessThan(last.middle);
    expect(out[1]).toBeNull(); // warmup
  });
});

describe('extractors', () => {
  it('closes/candles read from klines', () => {
    const klines: Kline[] = [
      { openTime: 0, open: '1', high: '3', low: '0.5', close: '2', volume: '10', closeTime: 1 },
    ];
    expect(closes(klines)).toEqual([2]);
    expect(candles(klines)).toEqual([{ high: 3, low: 0.5, close: 2 }]);
  });
});
