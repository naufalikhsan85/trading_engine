import { max } from 'drizzle-orm';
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

/** Newest stored open_time per exchange/symbol/interval, so a restart resumes instead of refetching. */
export async function loadLatestCandles(db: Db): Promise<Map<string, number>> {
  const rows = await db
    .select({ exchange: mdCandles.exchange, symbol: mdCandles.symbol, interval: mdCandles.interval, latest: max(mdCandles.openTime) })
    .from(mdCandles)
    .groupBy(mdCandles.exchange, mdCandles.symbol, mdCandles.interval);
  const out = new Map<string, number>();
  for (const r of rows) if (r.latest !== null) out.set(`${r.exchange}:${r.symbol}:${r.interval}`, Number(r.latest));
  return out;
}

/** Where to start fetching, or null if the series is already current. */
export function planStart(latest: number | undefined, days: number, interval: CandleInterval, now: number): number | null {
  const floor = now - days * DAY;
  const start = latest === undefined ? floor : Math.max(floor, latest + INTERVAL_MS[interval]);
  return start + INTERVAL_MS[interval] > now ? null : start;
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
  latest: Map<string, number>,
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
        const start = planStart(latest.get(`${job.exchange}:${symbol}:${iv}`), days, iv, Date.now());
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
