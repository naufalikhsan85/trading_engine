import { eq } from 'drizzle-orm';
import type { Database } from '../client.js';
import { tradeJournal, type NewTradeJournal, type TradeJournal } from '../schema/index.js';

export class TradeJournalRepository {
  constructor(private readonly db: Database) {}

  async create(values: NewTradeJournal): Promise<TradeJournal> {
    const [row] = await this.db.insert(tradeJournal).values(values).returning();
    if (!row) throw new Error('Failed to create trade journal entry');
    return row;
  }

  async findByPositionId(positionId: number): Promise<TradeJournal | undefined> {
    const [row] = await this.db.select().from(tradeJournal).where(eq(tradeJournal.positionId, positionId));
    return row;
  }
}
