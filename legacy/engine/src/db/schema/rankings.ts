import { index, integer, numeric, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';
import { exchangeEnum } from './enums.js';

export const rankings = pgTable(
  'rankings',
  {
    id: serial('id').primaryKey(),

    exchange: exchangeEnum('exchange').notNull(),
    symbol: text('symbol').notNull(),

    opportunityScore: numeric('opportunity_score', { precision: 5, scale: 2 }).notNull(),
    safetyScore: numeric('safety_score', { precision: 5, scale: 2 }).notNull(),
    confidenceScore: numeric('confidence_score', { precision: 5, scale: 2 }).notNull(),

    finalScore: numeric('final_score', { precision: 5, scale: 2 }).notNull(),
    rank: integer('rank').notNull().default(0),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('rankings_created_at_idx').on(table.createdAt)],
);

export type Ranking = typeof rankings.$inferSelect;
export type NewRanking = typeof rankings.$inferInsert;
