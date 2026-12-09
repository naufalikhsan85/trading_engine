import { and, desc, eq, lt } from 'drizzle-orm';
import type { Database } from '../client.js';
import { opportunities, type NewOpportunity, type Opportunity } from '../schema/index.js';
import type { ExchangeName } from '../../shared/enums/exchange.js';

export class OpportunitiesRepository {
  constructor(private readonly db: Database) {}

  async create(values: NewOpportunity): Promise<Opportunity> {
    const [row] = await this.db.insert(opportunities).values(values).returning();
    if (!row) throw new Error('Failed to create opportunity');
    return row;
  }

  async listRecent(limit = 50): Promise<Opportunity[]> {
    return this.db
      .select()
      .from(opportunities)
      .orderBy(desc(opportunities.createdAt))
      .limit(limit);
  }

  async findLatestBySymbol(exchange: ExchangeName, symbol: string): Promise<Opportunity | undefined> {
    const [row] = await this.db
      .select()
      .from(opportunities)
      .where(and(eq(opportunities.exchange, exchange), eq(opportunities.symbol, symbol)))
      .orderBy(desc(opportunities.createdAt))
      .limit(1);
    return row;
  }

  async deleteOlderThan(cutoff: Date): Promise<void> {
    await this.db.delete(opportunities).where(lt(opportunities.createdAt, cutoff));
  }
}
