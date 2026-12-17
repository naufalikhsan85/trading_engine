import { and, desc, eq, gte, lt } from 'drizzle-orm';
import type { Database } from '../client.js';
import { rankings, type NewRanking, type Ranking } from '../schema/index.js';
import type { ExchangeName } from '../../shared/enums/exchange.js';

export class RankingsRepository {
  constructor(private readonly db: Database) {}

  async create(values: NewRanking): Promise<Ranking> {
    const [row] = await this.db.insert(rankings).values(values).returning();
    if (!row) throw new Error('Failed to create ranking');
    return row;
  }

  async listSince(since: Date): Promise<Ranking[]> {
    return this.db.select().from(rankings).where(gte(rankings.createdAt, since));
  }

  async updateRank(id: number, rank: number): Promise<void> {
    await this.db.update(rankings).set({ rank }).where(eq(rankings.id, id));
  }

  async findLatestBySymbol(exchange: ExchangeName, symbol: string): Promise<Ranking | undefined> {
    const [row] = await this.db
      .select()
      .from(rankings)
      .where(and(eq(rankings.exchange, exchange), eq(rankings.symbol, symbol)))
      .orderBy(desc(rankings.createdAt))
      .limit(1);
    return row;
  }

  /**
   * Returns the strongest current opportunities: the LATEST ranking row per (exchange, symbol),
   * ordered by final score descending. The previous implementation ordered by createdAt first, so
   * it effectively returned the most-recently-inserted rows rather than the highest-scored ones —
   * meaning entry selection ignored the ranking when slots/capital were limited.
   */
  async listTop(limit = 20): Promise<Ranking[]> {
    const latestPerSymbol = await this.db
      .selectDistinctOn([rankings.exchange, rankings.symbol])
      .from(rankings)
      .orderBy(rankings.exchange, rankings.symbol, desc(rankings.createdAt));

    return latestPerSymbol
      .sort((a, b) => Number(b.finalScore) - Number(a.finalScore))
      .slice(0, limit);
  }

  async deleteOlderThan(cutoff: Date): Promise<void> {
    await this.db.delete(rankings).where(lt(rankings.createdAt, cutoff));
  }
}
