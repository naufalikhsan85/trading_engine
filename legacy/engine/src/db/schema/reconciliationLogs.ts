import { index, jsonb, pgTable, serial, timestamp } from 'drizzle-orm/pg-core';
import { exchangeEnum, reconciliationStatusEnum } from './enums.js';

export const reconciliationLogs = pgTable(
  'reconciliation_logs',
  {
    id: serial('id').primaryKey(),

    exchange: exchangeEnum('exchange').notNull(),
    status: reconciliationStatusEnum('status').notNull(),
    details: jsonb('details'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('reconciliation_logs_exchange_idx').on(table.exchange)],
);

export type ReconciliationLog = typeof reconciliationLogs.$inferSelect;
export type NewReconciliationLog = typeof reconciliationLogs.$inferInsert;
