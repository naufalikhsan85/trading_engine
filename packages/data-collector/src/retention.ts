import { lt } from 'drizzle-orm';
import type { Logger } from 'pino';
import { mdOrderbookSnapshots, mdTickers, mdTrades } from '@algo/contracts';
import type { Db } from './db.js';

/** Candles are kept indefinitely; tickers are trimmed to `days`, trades and book snapshots to `bookTradesDays` (default `days`). */
export async function purgeOld(db: Db, log: Logger, days: number, now = Date.now(), bookTradesDays = days): Promise<void> {
  const cutoff = now - days * 86_400_000;
  const cutoffBt = now - bookTradesDays * 86_400_000;
  await db.delete(mdTickers).where(lt(mdTickers.ts, cutoff));
  await db.delete(mdTrades).where(lt(mdTrades.ts, cutoffBt));
  await db.delete(mdOrderbookSnapshots).where(lt(mdOrderbookSnapshots.ts, cutoffBt));
  log.info({ cutoff, cutoffBt }, 'retention purge done');
}
