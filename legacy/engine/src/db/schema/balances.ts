import { numeric, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';
import { exchangeEnum } from './enums.js';

export const balances = pgTable('balances', {
  id: serial('id').primaryKey(),

  exchange: exchangeEnum('exchange').notNull(),
  asset: text('asset').notNull(),

  available: numeric('available', { precision: 20, scale: 8 }).notNull(),
  locked: numeric('locked', { precision: 20, scale: 8 }).notNull(),
  total: numeric('total', { precision: 20, scale: 8 }).notNull(),

  snapshotTime: timestamp('snapshot_time', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type Balance = typeof balances.$inferSelect;
export type NewBalance = typeof balances.$inferInsert;
