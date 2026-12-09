import { max, min } from 'drizzle-orm';
import type { Logger } from 'pino';
import { INTERVAL_MS, mdCandles, type CandleInterval, type ExchangeId } from '@algo/contracts';
import { backfillHistory as binanceBackfill } from './binance/backfill.js';
import type { BinanceRest } from './binance/rest.js';
import type { Db } from './db.js';
import { EndpointBlockedError } from './http.js';
import { INDODAX_TF } from './indodax/parsers.js';
import { backfillHistory as indodaxBackfill } from './indodax/backfill.js';
import type { IndodaxRest } from './indodax/rest.js';
import type { MarketDataSink } from './sink.js';

const DAY = 86_400_000;

export interface SeriesBounds {
  earliest: number;
  latest: number;
}

/** Oldest and newest stored open_time per exchange/symbol/interval. */
export async function loadSeriesBounds(db: Db): Promise<Map<string, SeriesBounds>> {
  const rows = await db
    .select({
      exchange: mdCandles.exchange,
      symbol: mdCandles.symbol,
      interval: mdCandles.interval,
      earliest: min(mdCandles.openTime),
      latest: max(mdCandles.openTime),
    })
    .from(mdCandles)
    .groupBy(mdCandles.exchange, mdCandles.symbol, mdCandles.interval);
  const out = new Map<string, SeriesBounds>();
  for (const r of rows) {
    if (r.latest !== null && r.earliest !== null) out.set(`${r.exchange}:${r.symbol}:${r.interval}`, { earliest: Number(r.earliest), latest: Number(r.latest) });
  }
  return out;
}

/**
 * Where to start fetching, or null if the series is already complete. Resumes after the newest bar,
 * but when the stored history starts later than the requested window it refetches from the window
 * start (inserts are idempotent) so a shallow earlier run does not leave the history short forever.
 */
export function planStart(bounds: SeriesBounds | undefined, days: number, interval: CandleInterval, now: number): number | null {
  const step = INTERVAL_MS[interval];
  const floor = now - days * DAY;
  let start: number;
  if (bounds === undefined) start = floor;
  else if (bounds.earliest > floor + 2 * step) start = floor;
  else start = Math.max(floor, bounds.latest + step);
  return start + step > now ? null : start;
}

export interface BackfillJob {
  exchange: ExchangeId;
  symbols: string[];
  rest: BinanceRest | IndodaxRest;
}

/**
 * Walks every symbol for each configured interval, largest interval first (cheapest, most
 * useful for long-term decisions). All requests share the live limiter, so backfill never
 * starves the live feeds beyond what the budget allows.
 */
export async function runBackfill(
  jobs: BackfillJob[],
  plan: Partial<Record<CandleInterval, number>>,
  bounds: Map<string, SeriesBounds>,
  sink: MarketDataSink,
  log: Logger,
  shouldStop: () => boolean,
): Promise<void> {
  const intervals = (Object.keys(plan) as CandleInterval[]).sort((a, b) => INTERVAL_MS[b] - INTERVAL_MS[a]);
  for (const iv of intervals) {
    const days = plan[iv]!;
    for (const job of jobs) {
      if (job.exchange === 'indodax' && !INDODAX_TF[iv]) continue;
      let bars = 0;
      let done = 0;
      for (const symbol of job.symbols) {
        if (shouldStop()) return;
        const start = planStart(bounds.get(`${job.exchange}:${symbol}:${iv}`), days, iv, Date.now());
        if (start === null) continue;
        try {
          bars +=
            job.exchange === 'binance'
              ? await binanceBackfill(job.rest as BinanceRest, sink, symbol, iv, start)
              : await indodaxBackfill(job.rest as IndodaxRest, sink, symbol, iv, start);
          done++;
        } catch (err) {
          if (err instanceof EndpointBlockedError) {
            log.warn({ exchange: job.exchange, interval: iv }, 'endpoint paused after a 403, skipping the rest of this pass');
            break;
          }
          log.warn({ err, exchange: job.exchange, symbol, interval: iv }, 'backfill failed for symbol');
        }
      }
      log.info({ exchange: job.exchange, interval: iv, symbols: done, bars }, 'backfill pass done');
    }
  }
}
