import { index, integer, pgTable, serial, timestamp } from 'drizzle-orm/pg-core';
import { exchangeEnum, exchangeHealthStatusEnum } from './enums.js';

export const exchangeHealth = pgTable(
  'exchange_health',
  {
    id: serial('id').primaryKey(),

    exchange: exchangeEnum('exchange').notNull(),
    status: exchangeHealthStatusEnum('status').notNull(),
    latencyMs: integer('latency_ms'),
    lastSuccess: timestamp('last_success', { withTimezone: true }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('exchange_health_exchange_idx').on(table.exchange)],
);

export type ExchangeHealth = typeof exchangeHealth.$inferSelect;
export type NewExchangeHealth = typeof exchangeHealth.$inferInsert;
