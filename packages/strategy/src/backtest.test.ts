import { describe, expect, it } from 'vitest';
import { backtestMomentum } from './backtest.js';
import { DEFAULT_PARAMS } from './momentum.js';

const DAY = 86_400_000;
const mk = (n: number, f: (i: number) => number) => ({ times: Array.from({ length: n }, (_, i) => i * DAY), closes: Array.from({ length: n }, (_, i) => f(i)) });
const params = { ...DEFAULT_PARAMS, topK: 1, minHistoryDays: 110 };
const base = { params, benchmark: 'BTCUSDT', rebalanceDays: 1, startIndex: 110 };

describe('backtestMomentum', () => {
  it('earns the trend with zero cost and is flat in cash with no trend', () => {
    const up = new Map([['BTCUSDT', mk(200, (i) => 100 * 1.01 ** i)]]);
    const r = backtestMomentum(up, { ...base, costPerTurnover: 0 });
    expect(r.totalReturn).toBeGreaterThan(0.5);
    expect(r.maxDrawdown).toBeLessThan(0.01);

    const down = new Map([['BTCUSDT', mk(200, (i) => 300 - i)]]);
    const d = backtestMomentum(down, { ...base, costPerTurnover: 0.004 });
    expect(d.totalReturn).toBe(0);
    expect(d.avgExposure).toBe(0);
  });

  it('costs reduce the result', () => {
    const s = new Map([
      ['BTCUSDT', mk(250, (i) => 100 * 1.004 ** i)],
      ['AAAUSDT', mk(250, (i) => 100 * (1 + 0.02 * Math.sin(i / 3)) * 1.003 ** i)],
    ]);
    const free = backtestMomentum(s, { ...base, costPerTurnover: 0 });
    const paid = backtestMomentum(s, { ...base, costPerTurnover: 0.005 });
    expect(paid.totalReturn).toBeLessThan(free.totalReturn);
  });
});
