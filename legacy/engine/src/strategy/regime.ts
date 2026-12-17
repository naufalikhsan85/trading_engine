import type { Kline } from '../shared/types/exchange.js';
import { adx, candles, closes, sma } from '../indicator/indicators.js';

/** Market regime derived from the benchmark (BTC). Strategies gate entries on this. */
export type Regime = 'BULL' | 'BEAR' | 'SIDEWAYS';

export interface RegimeConfig {
  /** Trend-filter SMA period on the benchmark close. */
  smaPeriod: number;
  /** ADX period and the threshold above which the market is considered "trending". */
  adxPeriod: number;
  adxTrendThreshold: number;
}

export const DEFAULT_REGIME_CONFIG: RegimeConfig = {
  smaPeriod: 50,
  adxPeriod: 14,
  adxTrendThreshold: 20,
};

/**
 * Classifies each benchmark bar as BULL / BEAR / SIDEWAYS, oldest first, aligned to `benchmark`.
 * `null` during warmup. A bar is BULL when price is above its SMA AND the market is trending up
 * (ADX above threshold with +DI > -DI); BEAR is the mirror; everything else is SIDEWAYS (chop).
 * Momentum should only fire in BULL, run reduced in SIDEWAYS, and be disabled in BEAR.
 */
export function regimeSeries(benchmark: Kline[], config: RegimeConfig = DEFAULT_REGIME_CONFIG): (Regime | null)[] {
  const closeSeq = closes(benchmark);
  const smaSeq = sma(closeSeq, config.smaPeriod);
  const adxSeq = adx(candles(benchmark), config.adxPeriod);

  return benchmark.map((k, i) => {
    const smaVal = smaSeq[i] ?? null;
    const a = adxSeq[i];
    if (smaVal === null || a === undefined || a.adx === null || a.plusDi === null || a.minusDi === null) {
      return null;
    }
    const price = Number(k.close);
    const trending = a.adx >= config.adxTrendThreshold;
    if (price > smaVal && trending && a.plusDi > a.minusDi) return 'BULL';
    if (price < smaVal && trending && a.minusDi > a.plusDi) return 'BEAR';
    return 'SIDEWAYS';
  });
}

/**
 * Aligns any benchmark-indexed series to another symbol's bars by open time. For each target bar it
 * uses the most recent benchmark value at or before that bar's open time (no lookahead). Returns
 * `null` where no benchmark bar exists yet.
 */
export function alignSeriesTo<T>(targetBars: Kline[], benchmark: Kline[], series: (T | null)[]): (T | null)[] {
  let b = 0;
  return targetBars.map((bar) => {
    while (b + 1 < benchmark.length && benchmark[b + 1]!.openTime <= bar.openTime) b++;
    if (benchmark.length === 0 || benchmark[b]!.openTime > bar.openTime) return null;
    return series[b] ?? null;
  });
}

/** Aligns a benchmark regime series to another symbol's bars by open time (see alignSeriesTo). */
export function alignRegimeTo(
  targetBars: Kline[],
  benchmark: Kline[],
  benchmarkRegime: (Regime | null)[],
): (Regime | null)[] {
  return alignSeriesTo(targetBars, benchmark, benchmarkRegime);
}
