import { describe, expect, it } from 'vitest';
import { buildDailyBar } from './synthCandles.js';

describe('buildDailyBar', () => {
  const end = { last: 105, high: 110, low: 95, volumeBase: 12, volumeQuote: 1200 };
  it('uses previous close as open and the day-end rolling range for high/low', () => {
    expect(buildDailyBar({ prevClose: 100, firstLast: 99, minLast: 96, maxLast: 108, end })).toEqual({ open: 100, high: 110, low: 95, close: 105, volume: 12, quoteVolume: 1200 });
  });
  it('widens the range by sampled prices and falls back to the first sample for open', () => {
    const b = buildDailyBar({ prevClose: null, firstLast: 99, minLast: 90, maxLast: 120, end });
    expect(b.open).toBe(99);
    expect(b.high).toBe(120);
    expect(b.low).toBe(90);
  });
  it('keeps open and close inside high/low', () => {
    const b = buildDailyBar({ prevClose: 200, firstLast: 99, minLast: 96, maxLast: 108, end });
    expect(b.high).toBe(200);
    expect(b.low).toBe(95);
  });
});
