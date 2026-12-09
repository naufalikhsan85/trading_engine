import { and, desc, eq, lt } from 'drizzle-orm';
import type { Database } from '../client.js';
import { marketSnapshots, type MarketSnapshot, type NewMarketSnapshot } from '../schema/index.js';
import type { ExchangeName } from '../../shared/enums/exchange.js';

export class MarketSnapshotsRepository {
  constructor(private readonly db: Database) {}

  async create(values: NewMarketSnapshot): Promise<MarketSnapshot> {
    const [row] = await this.db.insert(marketSnapshots).values(values).returning();
    if (!row) throw new Error('Failed to create market snapshot');
    return row;
  }

  async listRecent(limit = 50): Promise<MarketSnapshot[]> {
    return this.db
      .select()
      .from(marketSnapshots)
      .orderBy(desc(marketSnapshots.snapshotTime))
      .limit(limit);
  }

  async listBySymbol(
    exchange: ExchangeName,
    symbol: string,
    limit = 50,
  ): Promise<MarketSnapshot[]> {
    return this.db
      .select()
      .from(marketSnapshots)
      .where(and(eq(marketSnapshots.exchange, exchange), eq(marketSnapshots.symbol, symbol)))
      .orderBy(desc(marketSnapshots.snapshotTime))
      .limit(limit);
  }

  async deleteOlderThan(cutoff: Date): Promise<void> {
    await this.db.delete(marketSnapshots).where(lt(marketSnapshots.snapshotTime, cutoff));
  }
}
