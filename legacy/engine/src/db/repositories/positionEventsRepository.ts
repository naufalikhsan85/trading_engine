import { desc, eq } from 'drizzle-orm';
import type { Database } from '../client.js';
import { positionEvents, type NewPositionEvent, type PositionEvent } from '../schema/index.js';

export class PositionEventsRepository {
  constructor(private readonly db: Database) {}

  async create(values: NewPositionEvent): Promise<PositionEvent> {
    const [row] = await this.db.insert(positionEvents).values(values).returning();
    if (!row) throw new Error('Failed to create position event');
    return row;
  }

  async listByPositionId(positionId: number): Promise<PositionEvent[]> {
    return this.db
      .select()
      .from(positionEvents)
      .where(eq(positionEvents.positionId, positionId))
      .orderBy(desc(positionEvents.createdAt));
  }
}
