import { eq } from 'drizzle-orm';
import type { Database } from '../client.js';
import { fills, type Fill, type NewFill } from '../schema/index.js';

export class FillsRepository {
  constructor(private readonly db: Database) {}

  async create(values: NewFill): Promise<Fill> {
    const [row] = await this.db.insert(fills).values(values).returning();
    if (!row) throw new Error('Failed to create fill');
    return row;
  }

  async listByOrderId(orderId: number): Promise<Fill[]> {
    return this.db.select().from(fills).where(eq(fills.orderId, orderId));
  }
}
