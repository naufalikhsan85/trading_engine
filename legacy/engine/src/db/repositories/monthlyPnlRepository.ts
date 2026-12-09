import { and, eq } from 'drizzle-orm';
import type { Database } from '../client.js';
import { monthlyPnl, type MonthlyPnl, type NewMonthlyPnl } from '../schema/index.js';
import type { TradingMode } from '../../shared/enums/tradingMode.js';

export class MonthlyPnlRepository {
  constructor(private readonly db: Database) {}

  async upsertForMonth(
    year: number,
    month: number,
    mode: TradingMode,
    values: Omit<NewMonthlyPnl, 'year' | 'month' | 'mode'>,
  ): Promise<MonthlyPnl> {
    const [row] = await this.db
      .insert(monthlyPnl)
      .values({ ...values, mode, year, month })
      .onConflictDoUpdate({
        target: [monthlyPnl.mode, monthlyPnl.year, monthlyPnl.month],
        set: {
          realizedPnl: values.realizedPnl,
          returnPct: values.returnPct,
          drawdownPct: values.drawdownPct,
        },
      })
      .returning();
    if (!row) throw new Error('Failed to upsert monthly PnL');
    return row;
  }

  async findByYearMonth(
    year: number,
    month: number,
    mode: TradingMode,
  ): Promise<MonthlyPnl | undefined> {
    const [row] = await this.db
      .select()
      .from(monthlyPnl)
      .where(
        and(eq(monthlyPnl.year, year), eq(monthlyPnl.month, month), eq(monthlyPnl.mode, mode)),
      );
    return row;
  }
}
