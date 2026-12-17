import { desc } from 'drizzle-orm';
import type { Database } from '../client.js';
import { reconciliationLogs, type NewReconciliationLog, type ReconciliationLog } from '../schema/index.js';

export class ReconciliationLogsRepository {
  constructor(private readonly db: Database) {}

  async create(values: NewReconciliationLog): Promise<ReconciliationLog> {
    const [row] = await this.db.insert(reconciliationLogs).values(values).returning();
    if (!row) throw new Error('Failed to create reconciliation log');
    return row;
  }

  async listRecent(limit = 50): Promise<ReconciliationLog[]> {
    return this.db.select().from(reconciliationLogs).orderBy(desc(reconciliationLogs.createdAt)).limit(limit);
  }
}
