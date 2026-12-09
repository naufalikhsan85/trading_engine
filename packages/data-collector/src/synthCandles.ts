import { sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import type { Db } from './db.js';

const DAY = 86_400_000;

export interface DayEndSample {
  last: number;
  /** Indodax ticker high/low/volume cover the rolling 24h, so at the last sample of a UTC day they describe that day. */
  high: number;
  low: number;
  volumeBase: number;
  volumeQuote: number;
}

export interface DailyBar {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  quoteVolume: number;
}

/**
 * Builds one UTC daily bar from ticker data, for when the candle endpoint refuses us. Approximation, flagged as
 * such by the caller: open = previous close (or first sample), high/low = max/min of the day-end rolling 24h
 * range and every sampled last, close = last sample, volume = day-end rolling 24h volume.
 */
export function buildDailyBar(input: { prevClose: number | null; firstLast: number; minLast: number; maxLast: number; end: DayEndSample }): DailyBar {
  const open = input.prevClose ?? input.firstLast;
  const close = input.end.last;
  const high = Math.max(input.end.high, input.maxLast, open, close);
  const low = Math.min(input.end.low, input.minLast, open, close);
  return { open, high, low, close, volume: input.end.volumeBase, quoteVolume: input.end.volumeQuote };
}

/** A day-end sample must be this close to midnight, otherwise the collector was down and the day is skipped. */
const MAX_END_GAP_MS = 15 * 60_000;
/** Minimum share of the expected 10 s samples to trust the day (collector uptime). */
const MIN_COVERAGE = 0.3;

interface Row extends Record<string, unknown> {
  n: string;
  first_last: string | null;
  min_last: string | null;
  max_last: string | null;
  e_ts: string | null;
  e_last: string | null;
  e_high: string | null;
  e_low: string | null;
  e_vb: string | null;
  e_vq: string | null;
  prev_close: string | null;
}

/**
 * Fills missing finalized UTC daily candles (last `lookbackDays`) for Indodax symbols from md_tickers. Never
 * overwrites: real candles from the exchange (upserted by the writer) replace these later when the endpoint works.
 */
export async function synthMissingDaily(db: Db, log: Logger, symbols: string[], now = Date.now(), lookbackDays = 3): Promise<number> {
  const today = Math.floor(now / DAY) * DAY;
  let inserted = 0;
  for (const symbol of symbols) {
    for (let d = lookbackDays; d >= 1; d--) {
      const start = today - d * DAY;
      const end = start + DAY;
      const have = await db.execute(sql`select 1 from md_candles where exchange='indodax' and symbol=${symbol} and "interval"='1d' and open_time=${start} limit 1`);
      if (have.rows.length > 0) continue;
      const res = await db.execute<Row>(sql`
        select
          (select count(*) from md_tickers where exchange='indodax' and symbol=${symbol} and ts >= ${start} and ts < ${end}) as n,
          (select last from md_tickers where exchange='indodax' and symbol=${symbol} and ts >= ${start} and ts < ${end} order by ts asc limit 1) as first_last,
          (select min(last) from md_tickers where exchange='indodax' and symbol=${symbol} and ts >= ${start} and ts < ${end}) as min_last,
          (select max(last) from md_tickers where exchange='indodax' and symbol=${symbol} and ts >= ${start} and ts < ${end}) as max_last,
          e.ts as e_ts, e.last as e_last, e.high as e_high, e.low as e_low, e.volume_base as e_vb, e.volume_quote as e_vq,
          (select close from md_candles where exchange='indodax' and symbol=${symbol} and "interval"='1d' and open_time=${start - DAY}) as prev_close
        from (select ts, last, high, low, volume_base, volume_quote from md_tickers
              where exchange='indodax' and symbol=${symbol} and ts >= ${end - MAX_END_GAP_MS} and ts < ${end}
              order by ts desc limit 1) e
        right join (select 1) x on true`);
      const r = res.rows[0];
      if (!r || r.e_ts === null || r.first_last === null) continue;
      if (Number(r.n) < MIN_COVERAGE * (DAY / 10_000)) continue;
      const bar = buildDailyBar({
        prevClose: r.prev_close === null ? null : Number(r.prev_close),
        firstLast: Number(r.first_last),
        minLast: Number(r.min_last),
        maxLast: Number(r.max_last),
        end: { last: Number(r.e_last), high: Number(r.e_high), low: Number(r.e_low), volumeBase: Number(r.e_vb), volumeQuote: Number(r.e_vq) },
      });
      await db.execute(sql`
        insert into md_candles (exchange, symbol, interval, open_time, open, high, low, close, volume, quote_volume)
        values ('indodax', ${symbol}, '1d', ${start}, ${bar.open}, ${bar.high}, ${bar.low}, ${bar.close}, ${bar.volume}, ${bar.quoteVolume})
        on conflict do nothing`);
      inserted++;
    }
  }
  if (inserted > 0) log.warn({ inserted }, 'synthesized daily candles from tickers (candle endpoint unavailable); approximate, replaced when real candles arrive');
  return inserted;
}
