import { and, desc, eq, gte, like, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import { INTERVAL_MS, mdCandles, type Candle } from '@algo/contracts';
import { planStart, type SeriesBounds } from './backfillRunner.js';
import type { Db } from './db.js';
import { EndpointBlockedError } from './http.js';

const DAY = 86_400_000;
const H4 = INTERVAL_MS['4h'];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Every 4 hours, after the 4h bar has closed: 4h candles of the most liquid Indodax IDR pairs, for the paper-only
 * 4-hour lane (it re-decides every 4 hours on rolling 24h bars, which needs ~340 days of 4h history). Only the top
 * pairs by 30-day turnover are fetched: the lane ranks a point-in-time top 10, so the long tail never matters, and
 * the Indodax history endpoint is asked as little as possible (a 403 stops the pass; never retried around).
 */
export interface Wide4hDeps {
  indodax: { history(symbol: string, interval: '4h', fromMs: number, toMs: number): Promise<Candle[]> };
  sink: { candle(c: Candle): void };
  log: Logger;
  shouldStop: () => boolean;
  now?: () => number;
}

export interface Wide4hOptions {
  days: number;
  /** Bars requested per call: the API documents no maximum range, so first-time history is walked in windows. */
  windowBars: number;
  gapMs: number;
}

export const WIDE_4H_DEFAULTS: Wide4hOptions = { days: 400, windowBars: 1000, gapMs: 2_000 };
export const WIDE_4H_TOP = 40;

export interface Wide4hResult {
  pairs: number;
  bars: number;
  errors: number;
  blocked: boolean;
}

export async function runWide4h(deps: Wide4hDeps, symbols: readonly string[], bounds: ReadonlyMap<string, SeriesBounds>, opts: Wide4hOptions = WIDE_4H_DEFAULTS): Promise<Wide4hResult> {
  const now = deps.now ?? Date.now;
  const res: Wide4hResult = { pairs: 0, bars: 0, errors: 0, blocked: false };
  for (const sym of symbols) {
    if (deps.shouldStop()) return res;
    const start = planStart(bounds.get(`indodax:${sym}:4h`), opts.days, '4h', now());
    if (start === null) continue;
    try {
      const end = now();
      for (let from = start; from < end; from += H4 * opts.windowBars) {
        const rows = await deps.indodax.history(sym, '4h', from, Math.min(end, from + H4 * opts.windowBars));
        for (const c of rows) {
          if (c.openTime + H4 <= end) {
            deps.sink.candle(c);
            res.bars++;
          }
        }
        if (from + H4 * opts.windowBars < end) await sleep(opts.gapMs);
      }
      res.pairs++;
    } catch (err) {
      if (err instanceof EndpointBlockedError) {
        res.blocked = true;
        deps.log.warn('wide 4h: indodax history paused after a 403, rest of the pass skipped');
        break;
      }
      res.errors++;
      deps.log.warn({ err, symbol: sym }, 'wide 4h: indodax history failed');
    }
    await sleep(opts.gapMs);
  }
  return res;
}

/** The most liquid IDR pairs by 30-day turnover (close x volume of the daily candles already stored). */
export async function topIdrByTurnover(db: Db, now: number, n = WIDE_4H_TOP): Promise<string[]> {
  const rows = await db
    .select({ symbol: mdCandles.symbol, t: sql<number>`sum(${mdCandles.close} * ${mdCandles.volume})` })
    .from(mdCandles)
    .where(and(eq(mdCandles.exchange, 'indodax'), eq(mdCandles.interval, '1d'), like(mdCandles.symbol, '%\\_idr'), gte(mdCandles.openTime, now - 30 * DAY)))
    .groupBy(mdCandles.symbol)
    .orderBy(desc(sql`sum(${mdCandles.close} * ${mdCandles.volume})`))
    .limit(n);
  const out = rows.map((r) => r.symbol);
  return out.includes('btc_idr') ? out : ['btc_idr', ...out.slice(0, n - 1)];
}

/** True once per 4h slot, `minute` minutes after the slot starts (the previous 4h bar must have closed). */
export function wide4hDue(now: number, lastSlot: number | null, minute: number): boolean {
  const slot = Math.floor(now / H4);
  return lastSlot !== slot && now - slot * H4 >= minute * 60_000;
}
