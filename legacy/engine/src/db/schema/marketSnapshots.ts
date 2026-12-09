import { index, numeric, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';
import { exchangeEnum } from './enums.js';

export const marketSnapshots = pgTable(
  'market_snapshots',
  {
    id: serial('id').primaryKey(),

    exchange: exchangeEnum('exchange').notNull(),
    symbol: text('symbol').notNull(),

    bid: numeric('bid', { precision: 20, scale: 8 }).notNull(),
    ask: numeric('ask', { precision: 20, scale: 8 }).notNull(),
    spread: numeric('spread', { precision: 20, scale: 8 }).notNull(),

    volume24h: numeric('volume_24h', { precision: 20, scale: 8 }).notNull(),
    volatility: numeric('volatility', { precision: 20, scale: 8 }).notNull(),

    bidDepth: numeric('bid_depth', { precision: 20, scale: 8 }).notNull(),
    askDepth: numeric('ask_depth', { precision: 20, scale: 8 }).notNull(),
    imbalance: numeric('imbalance', { precision: 20, scale: 8 }).notNull(),

    snapshotTime: timestamp('snapshot_time', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('market_snapshots_symbol_idx').on(table.symbol)],
);

export type MarketSnapshot = typeof marketSnapshots.$inferSelect;
export type NewMarketSnapshot = typeof marketSnapshots.$inferInsert;
