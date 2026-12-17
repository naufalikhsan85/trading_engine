import { and, desc, eq } from 'drizzle-orm';
import type { Database } from '../client.js';
import { balances, type Balance, type NewBalance } from '../schema/index.js';
import type { ExchangeName } from '../../shared/enums/exchange.js';

export class BalancesRepository {
  constructor(private readonly db: Database) {}

  async create(values: NewBalance): Promise<Balance> {
    const [row] = await this.db.insert(balances).values(values).returning();
    if (!row) throw new Error('Failed to create balance snapshot');
    return row;
  }

  async findById(id: number): Promise<Balance | undefined> {
    const [row] = await this.db.select().from(balances).where(eq(balances.id, id));
    return row;
  }

  async findLatestByExchangeAndAsset(
    exchange: ExchangeName,
    asset: string,
  ): Promise<Balance | undefined> {
    const [row] = await this.db
      .select()
      .from(balances)
      .where(and(eq(balances.exchange, exchange), eq(balances.asset, asset)))
      .orderBy(desc(balances.snapshotTime))
      .limit(1);
    return row;
  }

  async listByExchange(exchange: ExchangeName): Promise<Balance[]> {
    return this.db
      .select()
      .from(balances)
      .where(eq(balances.exchange, exchange))
      .orderBy(desc(balances.snapshotTime));
  }
}
