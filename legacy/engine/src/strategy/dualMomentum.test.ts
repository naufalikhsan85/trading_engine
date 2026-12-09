import { describe, expect, it } from 'vitest';
import { createDualMomentumStrategy, DEFAULT_DUAL_MOMENTUM_CONFIG, dualMomentumWarmup } from './dualMomentum.js';
import { runBacktest } from '../backtest/backtest.js';
import type { Kline } from '../shared/types/exchange.js';

function mkKlines(closeSeq: number[]): Kline[] {
  return closeSeq.map((c, i) => ({
    openTime: i * 3_600_000,
    open: String(i === 0 ? c : closeSeq[i - 1]),
    high: String(c * 1.005),
    low: String(c * 0.995),
    close: String(c),
    volume: '1',
    closeTime: i * 3_600_000 + 3_599_999,
  }));
}

const cfg = { ...DEFAULT_DUAL_MOMENTUM_CONFIG, momentumLookback: 10, emaTrendPeriod: 20, atrPeriod: 14, regimeConfig: { smaPeriod: 20, adxPeriod: 14, adxTrendThreshold: 20 } };

describe('createDualMomentumStrategy', () => {
  it('stays flat in a downtrend (BEAR regime / negative momentum)', () => {
    const down = mkKlines(Array.from({ length: 80 }, (_, i) => 300 - i * 2));
    const strategy = createDualMomentumStrategy(down, down, cfg);
    const result = runBacktest(down, strategy, {
      exchange: 'BINANCE',
      startingCapital: 10_000,
      warmupBars: dualMomentumWarmup(cfg),
    });
    expect(result.trades).toHaveLength(0); // never long a falling market
  });

  it('takes long trades in an uptrend where the asset leads the benchmark', () => {
    // Asset rises faster than the benchmark -> positive momentum AND positive relative strength.
    const asset = mkKlines(Array.from({ length: 120 }, (_, i) => 100 + i * 2));
    const benchmark = mkKlines(Array.from({ length: 120 }, (_, i) => 100 + i * 1));
    const strategy = createDualMomentumStrategy(asset, benchmark, cfg);
    const result = runBacktest(asset, strategy, {
      exchange: 'BINANCE',
      startingCapital: 10_000,
      warmupBars: dualMomentumWarmup(cfg),
    });
    expect(result.trades.length).toBeGreaterThan(0);
    expect(result.trades[0]!.entryReason.startsWith('dual_momentum')).toBe(true);
  });

  it('respects risk-per-trade sizing: notional stays within the max notional fraction', () => {
    const asset = mkKlines(Array.from({ length: 120 }, (_, i) => 100 + i * 2));
    const benchmark = mkKlines(Array.from({ length: 120 }, (_, i) => 100 + i * 1));
    const strategy = createDualMomentumStrategy(asset, benchmark, cfg);
    const result = runBacktest(asset, strategy, {
      exchange: 'BINANCE',
      startingCapital: 10_000,
      warmupBars: dualMomentumWarmup(cfg),
    });
    for (const t of result.trades) {
      const notional = Number(t.entryPrice) * Number(t.quantity);
      expect(notional).toBeLessThanOrEqual(10_000 * cfg.maxNotionalFraction + 1);
    }
  });
});
