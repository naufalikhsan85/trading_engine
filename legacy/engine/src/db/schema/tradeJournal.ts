import { index, integer, jsonb, numeric, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';
import { exchangeEnum, tradingModeEnum } from './enums.js';

export const tradeJournal = pgTable(
  'trade_journal',
  {
    id: serial('id').primaryKey(),

    mode: tradingModeEnum('mode').notNull().default('PAPER'),

    positionId: integer('position_id').notNull(),

    exchange: exchangeEnum('exchange').notNull(),
    symbol: text('symbol').notNull(),

    opportunityScore: numeric('opportunity_score', { precision: 5, scale: 2 }).notNull(),
    safetyScore: numeric('safety_score', { precision: 5, scale: 2 }).notNull(),
    confidenceScore: numeric('confidence_score', { precision: 5, scale: 2 }).notNull(),

    reasonJson: jsonb('reason_json').notNull(),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('trade_journal_position_id_idx').on(table.positionId)],
);

export type TradeJournal = typeof tradeJournal.$inferSelect;
export type NewTradeJournal = typeof tradeJournal.$inferInsert;
