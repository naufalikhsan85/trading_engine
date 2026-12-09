import type { Logger } from 'pino';
import { INTERVAL_MS, type CandleInterval } from '@algo/contracts';
import type { MarketDataSink } from '../sink.js';
import type { BinanceRest } from './rest.js';

/** Drop the still-forming bar; Binance returns it as the last row. */
export function onlyClosed<T extends { openTime: number }>(bars: T[], interval: CandleInterval, now: number): T[] {
  return bars.filter((b) => b.openTime + INTERVAL_MS[interval] <= now);
}

/**
 * Fetches the most recent `limit` bars of one interval for every symbol, sequentially
 * through the shared limiter. Used both for gap repair after reconnects and for the
 * intervals that are not streamed live.
 */
export async function sweepRecent(
  rest: BinanceRest,
  sink: MarketDataSink,
  log: Logger,
  symbols: string[],
  interval: CandleInterval,
  limit: number,
  shouldStop: () => boolean,
): Promise<number> {
  let n = 0;
  for (const symbol of symbols) {
    if (shouldStop()) break;
    try {
      const bars = onlyClosed(await rest.klines(symbol, interval, { limit }), interval, Date.now());
      for (const b of bars) sink.candle(b);
      n += bars.length;
    } catch (err) {
      log.warn({ err, symbol, interval }, 'binance kline sweep failed for symbol');
    }
  }
  return n;
}

/** Pages history forward in 1000-bar requests from `from` (epoch ms) until now. */
export async function backfillHistory(
  rest: BinanceRest,
  sink: MarketDataSink,
  symbol: string,
  interval: CandleInterval,
  from: number,
): Promise<number> {
  let start = from;
  let total = 0;
  for (;;) {
    const bars = onlyClosed(await rest.klines(symbol, interval, { startTime: start, limit: 1000 }), interval, Date.now());
    for (const b of bars) sink.candle(b);
    total += bars.length;
    const last = bars[bars.length - 1];
    if (!last || bars.length < 1000) break;
    start = last.openTime + INTERVAL_MS[interval];
  }
  return total;
}
