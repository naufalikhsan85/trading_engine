import { desc } from 'drizzle-orm';
import type { Database } from '../client.js';
import { systemEvents, type NewSystemEvent, type SystemEvent } from '../schema/index.js';

export class SystemEventsRepository {
  constructor(private readonly db: Database) {}

  async create(values: NewSystemEvent): Promise<SystemEvent> {
    const [row] = await this.db.insert(systemEvents).values(values).returning();
    if (!row) throw new Error('Failed to create system event');
    return row;
  }

  async listRecent(limit = 50): Promise<SystemEvent[]> {
    return this.db.select().from(systemEvents).orderBy(desc(systemEvents.createdAt)).limit(limit);
  }
}
