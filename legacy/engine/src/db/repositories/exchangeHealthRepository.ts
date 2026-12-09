import { desc, eq } from 'drizzle-orm';
import type { Database } from '../client.js';
import { exchangeHealth, type ExchangeHealth, type NewExchangeHealth } from '../schema/index.js';
import type { ExchangeName } from '../../shared/enums/exchange.js';

export class ExchangeHealthRepository {
  constructor(private readonly db: Database) {}

  async create(values: NewExchangeHealth): Promise<ExchangeHealth> {
    const [row] = await this.db.insert(exchangeHealth).values(values).returning();
    if (!row) throw new Error('Failed to create exchange health record');
    return row;
  }

  async findLatestByExchange(exchange: ExchangeName): Promise<ExchangeHealth | undefined> {
    const [row] = await this.db
      .select()
      .from(exchangeHealth)
      .where(eq(exchangeHealth.exchange, exchange))
      .orderBy(desc(exchangeHealth.createdAt))
      .limit(1);
    return row;
  }

  async listRecent(limit = 50): Promise<ExchangeHealth[]> {
    return this.db.select().from(exchangeHealth).orderBy(desc(exchangeHealth.createdAt)).limit(limit);
  }
}
