import { date, numeric, pgTable, serial, timestamp, unique } from 'drizzle-orm/pg-core';
import { tradingModeEnum } from './enums.js';

export const dailyPnl = pgTable(
  'daily_pnl',
  {
    id: serial('id').primaryKey(),

    mode: tradingModeEnum('mode').notNull().default('PAPER'),

    date: date('date').notNull(),

    realizedPnl: numeric('realized_pnl', { precision: 20, scale: 8 }).notNull(),
    unrealizedPnl: numeric('unrealized_pnl', { precision: 20, scale: 8 }).notNull(),
    equity: numeric('equity', { precision: 20, scale: 8 }).notNull(),
    returnPct: numeric('return_pct', { precision: 10, scale: 4 }).notNull(),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique('daily_pnl_mode_date_unique').on(table.mode, table.date)],
);

export type DailyPnl = typeof dailyPnl.$inferSelect;
export type NewDailyPnl = typeof dailyPnl.$inferInsert;
