import { integer, numeric, pgTable, serial, timestamp, unique } from 'drizzle-orm/pg-core';
import { tradingModeEnum } from './enums.js';

export const monthlyPnl = pgTable(
  'monthly_pnl',
  {
    id: serial('id').primaryKey(),

    mode: tradingModeEnum('mode').notNull().default('PAPER'),

    year: integer('year').notNull(),
    month: integer('month').notNull(),

    realizedPnl: numeric('realized_pnl', { precision: 20, scale: 8 }).notNull(),
    returnPct: numeric('return_pct', { precision: 10, scale: 4 }).notNull(),
    drawdownPct: numeric('drawdown_pct', { precision: 10, scale: 4 }).notNull(),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique('monthly_pnl_mode_year_month_unique').on(table.mode, table.year, table.month)],
);

export type MonthlyPnl = typeof monthlyPnl.$inferSelect;
export type NewMonthlyPnl = typeof monthlyPnl.$inferInsert;
