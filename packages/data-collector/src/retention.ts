import { and, inArray, lt } from 'drizzle-orm';
import type { Logger } from 'pino';
import { mdCandles, mdOrderbookSnapshots, mdTickers, mdTrades } from '@algo/contracts';
import type { Db } from './db.js';

/** Candles are kept indefinitely; tickers are trimmed to `days`, trades and book snapshots to `bookTradesDays` (default `days`). */
export async function purgeOld(db: Db, log: Logger, days: number, now = Date.now(), bookTradesDays = days, intradayCandleDays = 0): Promise<void> {
  const cutoff = now - days * 86_400_000;
  const cutoffBt = now - bookTradesDays * 86_400_000;
  await db.delete(mdTickers).where(lt(mdTickers.ts, cutoff));
  await db.delete(mdTrades).where(lt(mdTrades.ts, cutoffBt));
  await db.delete(mdOrderbookSnapshots).where(lt(mdOrderbookSnapshots.ts, cutoffBt));
  if (intradayCandleDays > 0) {
    const cutoffC = now - intradayCandleDays * 86_400_000;
    await db.delete(mdCandles).where(and(inArray(mdCandles.interval, ['1m', '5m', '15m']), lt(mdCandles.openTime, cutoffC)));
  }
  log.info({ cutoff, cutoffBt }, 'retention purge done');
}
