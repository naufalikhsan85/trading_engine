import { index, numeric, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';
import { exchangeEnum } from './enums.js';

export const opportunities = pgTable(
  'opportunities',
  {
    id: serial('id').primaryKey(),

    exchange: exchangeEnum('exchange').notNull(),
    symbol: text('symbol').notNull(),

    spreadScore: numeric('spread_score', { precision: 5, scale: 2 }).notNull(),
    liquidityScore: numeric('liquidity_score', { precision: 5, scale: 2 }).notNull(),
    volatilityScore: numeric('volatility_score', { precision: 5, scale: 2 }).notNull(),
    momentumScore: numeric('momentum_score', { precision: 5, scale: 2 }).notNull(),
    depthScore: numeric('depth_score', { precision: 5, scale: 2 }).notNull(),
    fillProbability: numeric('fill_probability', { precision: 5, scale: 2 }).notNull(),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('opportunities_created_at_idx').on(table.createdAt)],
);

export type Opportunity = typeof opportunities.$inferSelect;
export type NewOpportunity = typeof opportunities.$inferInsert;
