import { lt } from 'drizzle-orm';
import type { Logger } from 'pino';
import { mdOrderbookSnapshots, mdTickers, mdTrades } from '@algo/contracts';
import type { Db } from './db.js';

/** Candles are kept indefinitely; high-volume tables are trimmed to `days`. */
export async function purgeOld(db: Db, log: Logger, days: number, now = Date.now()): Promise<void> {
  const cutoff = now - days * 86_400_000;
  await db.delete(mdTickers).where(lt(mdTickers.ts, cutoff));
  await db.delete(mdTrades).where(lt(mdTrades.ts, cutoff));
  await db.delete(mdOrderbookSnapshots).where(lt(mdOrderbookSnapshots.ts, cutoff));
  log.info({ cutoff }, 'retention purge done');
}
