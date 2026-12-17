import { and, eq, max } from 'drizzle-orm';
import type { Logger } from 'pino';
import { crossVenuePairs, mdFundingRates, type Candle, type FundingRate, type SymbolInfo } from '@algo/contracts';
import { onlyClosed } from './binance/backfill.js';
import { perpFor } from './binance/futures.js';
import { planStart, type SeriesBounds } from './backfillRunner.js';
import type { Db } from './db.js';
import { EndpointBlockedError } from './http.js';

const DAY = 86_400_000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Once a day, after the UTC close: daily candles for EVERY Indodax IDR pair (the point-in-time universe needs
 * the whole market, not a hand-picked list), plus public Binance data for the same coins: spot daily quote
 * volume and perpetual funding rates (crowding / attention filters of the momentum-vote paper lane).
 * Binance goes first (fast); Indodax last, paced gently, so "today's Indodax bar exists for ~all pairs"
 * also means the Binance part of the run is done.
 */
export interface WideDailyDeps {
  indodax: { history(symbol: string, interval: '1d', fromMs: number, toMs: number): Promise<Candle[]> };
  binance: { klines(symbol: string, interval: '1d', opts: { startTime?: number; limit?: number }): Promise<Candle[]> };
  futures: { perpetuals(): Promise<Set<string>>; fundingRates(symbol: string, startTime: number): Promise<FundingRate[]> };
  sink: { candle(c: Candle): void; funding(r: FundingRate): void };
  log: Logger;
  shouldStop: () => boolean;
  now?: () => number;
}

export interface WideDailyOptions {
  indodaxDays: number;
  binanceDays: number;
  fundingDays: number;
  indodaxGapMs: number;
  binanceGapMs: number;
  fundingGapMs: number;
}

export const WIDE_DAILY_DEFAULTS: WideDailyOptions = {
  indodaxDays: 400,
  binanceDays: 120,
  fundingDays: 30,
  indodaxGapMs: 2_000,
  binanceGapMs: 200,
  fundingGapMs: 700,
};

export interface WideDailyResult {
  indodaxPairs: number;
  indodaxBars: number;
  binanceSymbols: number;
  binanceBars: number;
  perps: number;
  fundingRows: number;
  errors: number;
  blocked: string[];
}

export async function runWideDaily(
  deps: WideDailyDeps,
  universe: { indodax: SymbolInfo[]; binance: SymbolInfo[] },
  bounds: ReadonlyMap<string, SeriesBounds>,
  fundingLatest: ReadonlyMap<string, number>,
  opts: WideDailyOptions = WIDE_DAILY_DEFAULTS,
): Promise<WideDailyResult> {
  const now = deps.now ?? Date.now;
  const res: WideDailyResult = { indodaxPairs: 0, indodaxBars: 0, binanceSymbols: 0, binanceBars: 0, perps: 0, fundingRows: 0, errors: 0, blocked: [] };
  const pairs = crossVenuePairs(universe.binance, universe.indodax);

  // 1) Binance spot daily klines (quote volume) for every coin listed on both venues.
  for (const p of pairs) {
    if (deps.shouldStop()) return res;
    const start = planStart(bounds.get(`binance:${p.binance}:1d`), opts.binanceDays, '1d', now());
    if (start === null) continue;
    try {
      const bars = onlyClosed(await deps.binance.klines(p.binance, '1d', { startTime: start, limit: 1000 }), '1d', now());
      for (const b of bars) deps.sink.candle(b);
      res.binanceBars += bars.length;
      res.binanceSymbols++;
    } catch (err) {
      res.errors++;
      deps.log.warn({ err, symbol: p.binance }, 'wide daily: binance klines failed');
    }
    await sleep(opts.binanceGapMs);
  }

  // 2) Funding history of the matching USDT perpetual, incrementally after the newest stored event. Every Indodax
  //    IDR coin with a perp counts, also those without a Binance SPOT market (e.g. new meme coins), as in the research.
  const idrBases = [...new Set(universe.indodax.filter((s) => s.quote.toLowerCase() === 'idr' && s.status === 'trading').map((s) => s.base.toLowerCase()))].sort();
  try {
    const perps = await deps.futures.perpetuals();
    for (const base of idrBases) {
      if (deps.shouldStop()) return res;
      const perp = perpFor(base, perps);
      if (!perp) continue;
      res.perps++;
      const last = fundingLatest.get(perp);
      const floor = now() - opts.fundingDays * DAY;
      const start = last === undefined || last < floor ? floor : last + 1;
      try {
        const rows = await deps.futures.fundingRates(perp, start);
        for (const r of rows) deps.sink.funding(r);
        res.fundingRows += rows.length;
      } catch (err) {
        if (err instanceof EndpointBlockedError) {
          res.blocked.push('binance-fapi');
          break;
        }
        res.errors++;
        deps.log.warn({ err, symbol: perp }, 'wide daily: funding failed');
      }
      await sleep(opts.fundingGapMs);
    }
  } catch (err) {
    res.errors++;
    deps.log.warn({ err }, 'wide daily: futures exchangeInfo failed, funding skipped');
  }

  // 3) Indodax daily candles for every IDR pair that is trading.
  const idr = universe.indodax.filter((s) => s.quote.toLowerCase() === 'idr' && s.status === 'trading').map((s) => s.symbol).sort();
  for (const sym of idr) {
    if (deps.shouldStop()) return res;
    const start = planStart(bounds.get(`indodax:${sym}:1d`), opts.indodaxDays, '1d', now());
    if (start === null) continue;
    try {
      const end = now();
      const rows = await deps.indodax.history(sym, '1d', start, end);
      for (const c of rows) {
        if (c.openTime + DAY <= end) {
          deps.sink.candle(c);
          res.indodaxBars++;
        }
      }
      res.indodaxPairs++;
    } catch (err) {
      if (err instanceof EndpointBlockedError) {
        // A 403 means "stop asking": never retry around it.
        res.blocked.push('indodax');
        deps.log.warn('wide daily: indodax history paused after a 403, rest of the pass skipped');
        break;
      }
      res.errors++;
      deps.log.warn({ err, symbol: sym }, 'wide daily: indodax history failed');
    }
    await sleep(opts.indodaxGapMs);
  }
  return res;
}

/** Newest stored funding event per perp symbol. */
export async function loadFundingLatest(db: Db): Promise<Map<string, number>> {
  const rows = await db
    .select({ symbol: mdFundingRates.symbol, latest: max(mdFundingRates.ts) })
    .from(mdFundingRates)
    .where(and(eq(mdFundingRates.exchange, 'binance_usdm')))
    .groupBy(mdFundingRates.symbol);
  const out = new Map<string, number>();
  for (const r of rows) if (r.latest !== null) out.set(r.symbol, Number(r.latest));
  return out;
}

/** True once per UTC day, at or after `minuteOfDay` (UTC), for a run that has not happened yet that day. */
export function wideDailyDue(now: number, lastRunDay: number | null, minuteOfDay: number): boolean {
  const day = Math.floor(now / DAY);
  return lastRunDay !== day && now - day * DAY >= minuteOfDay * 60_000;
}
