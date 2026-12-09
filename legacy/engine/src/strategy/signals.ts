import { Decimal } from 'decimal.js';
import type { Kline } from '../shared/types/exchange.js';
import { closes, ema } from '../indicator/indicators.js';

/**
 * Time-series (absolute) momentum series: the N-bar return of close prices, oldest first, aligned to
 * `klines`. Positive means the asset is higher than `lookback` bars ago. `null` during warmup.
 * Jegadeesh-Titman / Moskowitz: assets trending up tend to keep trending up over short horizons.
 */
export function timeSeriesMomentum(klines: Kline[], lookback: number): (number | null)[] {
  return klines.map((k, i) => {
    if (i < lookback) return null;
    const past = new Decimal(klines[i - lookback]!.close);
    if (past.lte(0)) return null;
    return new Decimal(k.close).sub(past).div(past).toNumber();
  });
}

/** True when the close is above its own EMA(period) — a simple trend filter. `null` during warmup. */
export function aboveEma(klines: Kline[], period: number): (boolean | null)[] {
  const emaSeq = ema(closes(klines), period);
  return klines.map((k, i) => {
    const e = emaSeq[i] ?? null;
    if (e === null) return null;
    return Number(k.close) > e;
  });
}

/**
 * Cross-sectional relative strength vs a benchmark (BTC): the asset's lookback return minus the
 * benchmark's lookback return, aligned to `assetBars` by open time (no lookahead). Positive means the
 * asset is outperforming the market. Returns `null` where either side lacks enough history.
 */
export function relativeStrength(
  assetBars: Kline[],
  benchmark: Kline[],
  lookback: number,
): (number | null)[] {
  const assetMom = timeSeriesMomentum(assetBars, lookback);
  const benchMom = timeSeriesMomentum(benchmark, lookback);

  let b = 0;
  return assetBars.map((bar, i) => {
    const am = assetMom[i];
    if (am === null || am === undefined) return null;
    // Most recent benchmark bar at or before this asset bar.
    while (b + 1 < benchmark.length && benchmark[b + 1]!.openTime <= bar.openTime) b++;
    if (benchmark.length === 0 || benchmark[b]!.openTime > bar.openTime) return null;
    const bm = benchMom[b];
    if (bm === null || bm === undefined) return null;
    return am - bm;
  });
}
