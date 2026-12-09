import { and, desc, eq, gte } from 'drizzle-orm';
import type { Database } from '../client.js';
import { dailyPnl, type DailyPnl, type NewDailyPnl } from '../schema/index.js';
import type { TradingMode } from '../../shared/enums/tradingMode.js';

function toDateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export class DailyPnlRepository {
  constructor(private readonly db: Database) {}

  async upsertForDate(
    date: Date,
    mode: TradingMode,
    values: Omit<NewDailyPnl, 'date' | 'mode'>,
  ): Promise<DailyPnl> {
    const dateStr = toDateString(date);
    const [row] = await this.db
      .insert(dailyPnl)
      .values({ ...values, mode, date: dateStr })
      .onConflictDoUpdate({
        target: [dailyPnl.mode, dailyPnl.date],
        set: {
          realizedPnl: values.realizedPnl,
          unrealizedPnl: values.unrealizedPnl,
          equity: values.equity,
          returnPct: values.returnPct,
        },
      })
      .returning();
    if (!row) throw new Error('Failed to upsert daily PnL');
    return row;
  }

  async findByDate(date: Date, mode: TradingMode): Promise<DailyPnl | undefined> {
    const [row] = await this.db
      .select()
      .from(dailyPnl)
      .where(and(eq(dailyPnl.date, toDateString(date)), eq(dailyPnl.mode, mode)));
    return row;
  }

  async listSince(date: Date, mode: TradingMode): Promise<DailyPnl[]> {
    return this.db
      .select()
      .from(dailyPnl)
      .where(and(gte(dailyPnl.date, toDateString(date)), eq(dailyPnl.mode, mode)))
      .orderBy(desc(dailyPnl.date));
  }

  async listRecent(limit = 30, mode?: TradingMode): Promise<DailyPnl[]> {
    return this.db
      .select()
      .from(dailyPnl)
      .where(mode ? eq(dailyPnl.mode, mode) : undefined)
      .orderBy(desc(dailyPnl.date))
      .limit(limit);
  }
}
