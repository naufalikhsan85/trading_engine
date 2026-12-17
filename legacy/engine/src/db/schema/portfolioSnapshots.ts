import { index, numeric, pgTable, serial, timestamp } from 'drizzle-orm/pg-core';
import { tradingModeEnum } from './enums.js';

export const portfolioSnapshots = pgTable(
  'portfolio_snapshots',
  {
    id: serial('id').primaryKey(),

    mode: tradingModeEnum('mode').notNull().default('PAPER'),

    totalEquity: numeric('total_equity', { precision: 20, scale: 8 }).notNull(),
    activeCapital: numeric('active_capital', { precision: 20, scale: 8 }).notNull(),
    reserveCapital: numeric('reserve_capital', { precision: 20, scale: 8 }).notNull(),

    realizedPnl: numeric('realized_pnl', { precision: 20, scale: 8 }).notNull(),
    unrealizedPnl: numeric('unrealized_pnl', { precision: 20, scale: 8 }).notNull(),

    snapshotTime: timestamp('snapshot_time', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('portfolio_snapshots_snapshot_time_idx').on(table.snapshotTime)],
);

export type PortfolioSnapshot = typeof portfolioSnapshots.$inferSelect;
export type NewPortfolioSnapshot = typeof portfolioSnapshots.$inferInsert;
