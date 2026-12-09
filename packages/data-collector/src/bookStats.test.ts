import { describe, expect, it } from 'vitest';
import { buildBookSnapshot } from './bookStats.js';

describe('buildBookSnapshot', () => {
  it('computes spread in bps and quantity imbalance', () => {
    const s = buildBookSnapshot('binance', 'BTCUSDT', 1, [['99', '3'], ['98', '1']], [['101', '1']]);
    expect(s.spreadBps).toBe('200.0000');
    expect(s.imbalance).toBe('0.600000');
  });

  it('truncates to the requested depth', () => {
    const bids = Array.from({ length: 30 }, (_, i) => [String(100 - i), '1'] as [string, string]);
    expect(buildBookSnapshot('binance', 'X', 1, bids, [], 20).bids).toHaveLength(20);
  });

  it('returns null stats for an empty side or empty book', () => {
    const s = buildBookSnapshot('indodax', 'btc_idr', 1, [], []);
    expect(s.spreadBps).toBeNull();
    expect(s.imbalance).toBeNull();
  });
});
