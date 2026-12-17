import { desc } from 'drizzle-orm';
import type { Database } from '../client.js';
import { auditLogs, type AuditLog, type NewAuditLog } from '../schema/index.js';

export class AuditLogsRepository {
  constructor(private readonly db: Database) {}

  async create(values: NewAuditLog): Promise<AuditLog> {
    const [row] = await this.db.insert(auditLogs).values(values).returning();
    if (!row) throw new Error('Failed to create audit log');
    return row;
  }

  async listRecent(limit = 100): Promise<AuditLog[]> {
    return this.db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(limit);
  }
}
