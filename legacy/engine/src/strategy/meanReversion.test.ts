import { describe, expect, it } from 'vitest';
import { createMeanReversionStrategy, DEFAULT_MEAN_REVERSION_CONFIG, meanReversionWarmup } from './meanReversion.js';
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

const cfg = {
  ...DEFAULT_MEAN_REVERSION_CONFIG,
  rsiPeriod: 5,
  bollingerPeriod: 10,
  atrPeriod: 5,
  requireBelowLowerBand: false,
  // High ADX threshold so a gentle oscillation reads as SIDEWAYS (not alternating BULL/BEAR), letting
  // mean-reversion trade the dips. The regime/threshold tension is explored by the validation grid.
  regimeConfig: { smaPeriod: 10, adxPeriod: 5, adxTrendThreshold: 60 },
};

describe('createMeanReversionStrategy', () => {
  it('buys oversold dips in a ranging (sideways) market and reverts', () => {
    // Oscillating, range-bound market: troughs go oversold while the regime stays SIDEWAYS
    // (no sustained trend), which is exactly where mean-reversion should trade.
    const series = Array.from({ length: 160 }, (_, i) => 100 + 12 * Math.sin(i / 3));
    const klines = mkKlines(series);
    const strategy = createMeanReversionStrategy(klines, klines, cfg);
    const result = runBacktest(klines, strategy, {
      exchange: 'INDODAX',
      startingCapital: 10_000,
      warmupBars: meanReversionWarmup(cfg),
    });
    expect(result.trades.length).toBeGreaterThan(0);
    expect(result.trades[0]!.entryReason.startsWith('mean_reversion')).toBe(true);
  });

  it('does not catch falling knives in a sustained downtrend (BEAR regime)', () => {
    const down = mkKlines(Array.from({ length: 80 }, (_, i) => 300 - i * 2));
    const strategy = createMeanReversionStrategy(down, down, cfg);
    const result = runBacktest(down, strategy, {
      exchange: 'INDODAX',
      startingCapital: 10_000,
      warmupBars: meanReversionWarmup(cfg),
    });
    expect(result.trades).toHaveLength(0);
  });
});
