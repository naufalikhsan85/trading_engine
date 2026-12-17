import { INTERVAL_MS, type CandleInterval } from '@algo/contracts';
import type { MarketDataSink } from '../sink.js';
import type { IndodaxRest } from './rest.js';

/**
 * History for one pair/interval from `fromMs` to now, in windows of `windowBars` bars.
 * The API documents no maximum range, so windows stay small and are walked forward.
 */
export async function backfillHistory(
  rest: IndodaxRest,
  sink: MarketDataSink,
  symbol: string,
  interval: CandleInterval,
  fromMs: number,
  windowBars = 1000,
): Promise<number> {
  const step = INTERVAL_MS[interval] * windowBars;
  const end = Date.now();
  let total = 0;
  for (let start = fromMs; start < end; start += step) {
    const rows = await rest.history(symbol, interval, start, Math.min(end, start + step));
    for (const c of rows) {
      if (c.openTime + INTERVAL_MS[interval] <= end) {
        sink.candle(c);
        total++;
      }
    }
  }
  return total;
}
