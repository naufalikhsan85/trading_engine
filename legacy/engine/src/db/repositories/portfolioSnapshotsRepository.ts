import { desc, eq } from 'drizzle-orm';
import type { Database } from '../client.js';
import {
  portfolioSnapshots,
  type NewPortfolioSnapshot,
  type PortfolioSnapshot,
} from '../schema/index.js';
import type { TradingMode } from '../../shared/enums/tradingMode.js';

export class PortfolioSnapshotsRepository {
  constructor(private readonly db: Database) {}

  async create(values: NewPortfolioSnapshot): Promise<PortfolioSnapshot> {
    const [row] = await this.db.insert(portfolioSnapshots).values(values).returning();
    if (!row) throw new Error('Failed to create portfolio snapshot');
    return row;
  }

  async listRecent(limit = 50, mode?: TradingMode): Promise<PortfolioSnapshot[]> {
    return this.db
      .select()
      .from(portfolioSnapshots)
      .where(mode ? eq(portfolioSnapshots.mode, mode) : undefined)
      .orderBy(desc(portfolioSnapshots.snapshotTime))
      .limit(limit);
  }

  async findLatest(mode?: TradingMode): Promise<PortfolioSnapshot | undefined> {
    const [row] = await this.db
      .select()
      .from(portfolioSnapshots)
      .where(mode ? eq(portfolioSnapshots.mode, mode) : undefined)
      .orderBy(desc(portfolioSnapshots.snapshotTime))
      .limit(1);
    return row;
  }
}
