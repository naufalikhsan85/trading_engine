import { eq } from 'drizzle-orm';
import type { Database } from '../client.js';
import { botState, type BotState } from '../schema/index.js';

const SINGLETON_ID = 1;

export class BotStateRepository {
  constructor(private readonly db: Database) {}

  async get(): Promise<BotState> {
    const [row] = await this.db.select().from(botState).where(eq(botState.id, SINGLETON_ID));
    if (row) return row;

    const [created] = await this.db
      .insert(botState)
      .values({ id: SINGLETON_ID })
      .onConflictDoNothing()
      .returning();
    if (created) return created;

    const [existing] = await this.db.select().from(botState).where(eq(botState.id, SINGLETON_ID));
    if (!existing) throw new Error('Failed to initialize bot state');
    return existing;
  }

  async update(values: Partial<Omit<BotState, 'id'>>): Promise<BotState> {
    await this.get();
    const [row] = await this.db
      .update(botState)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(botState.id, SINGLETON_ID))
      .returning();
    if (!row) throw new Error('Failed to update bot state');
    return row;
  }

  /** Records a liveness heartbeat without touching pause/kill state. */
  async recordHeartbeat(now: Date): Promise<void> {
    await this.get();
    await this.db.update(botState).set({ lastHeartbeatAt: now }).where(eq(botState.id, SINGLETON_ID));
  }
}
