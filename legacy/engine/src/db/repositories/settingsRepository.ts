import { eq } from 'drizzle-orm';
import type { Database } from '../client.js';
import { settings, type NewSettings, type Settings } from '../schema/index.js';

export class SettingsRepository {
  constructor(private readonly db: Database) {}

  async create(values: NewSettings): Promise<Settings> {
    const [row] = await this.db.insert(settings).values(values).returning();
    if (!row) throw new Error('Failed to create settings');
    return row;
  }

  async findById(id: number): Promise<Settings | undefined> {
    const [row] = await this.db.select().from(settings).where(eq(settings.id, id));
    return row;
  }

  async findLatest(): Promise<Settings | undefined> {
    const [row] = await this.db.select().from(settings).orderBy(settings.id).limit(1);
    return row;
  }

  async update(id: number, values: Partial<NewSettings>): Promise<Settings | undefined> {
    const [row] = await this.db
      .update(settings)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(settings.id, id))
      .returning();
    return row;
  }
}
