import { boolean, integer, numeric, pgTable, serial, timestamp } from 'drizzle-orm/pg-core';

export const settings = pgTable('settings', {
  id: serial('id').primaryKey(),

  activeCapitalPct: numeric('active_capital_pct', { precision: 5, scale: 2 }).notNull(),
  reserveCapitalPct: numeric('reserve_capital_pct', { precision: 5, scale: 2 }).notNull(),

  minScore: numeric('min_score', { precision: 5, scale: 2 }).notNull(),
  minConfidence: numeric('min_confidence', { precision: 5, scale: 2 }).notNull(),

  dailyStopLoss: numeric('daily_stop_loss', { precision: 5, scale: 2 }).notNull(),
  weeklyStopLoss: numeric('weekly_stop_loss', { precision: 5, scale: 2 }).notNull(),
  monthlyStopLoss: numeric('monthly_stop_loss', { precision: 5, scale: 2 }).notNull(),

  maxPairExposure: numeric('max_pair_exposure', { precision: 5, scale: 2 }).notNull(),
  maxActiveExposure: numeric('max_active_exposure', { precision: 5, scale: 2 }).notNull(),

  maxOpenPositions: integer('max_open_positions').notNull(),

  paperMode: boolean('paper_mode').notNull().default(true),

  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type Settings = typeof settings.$inferSelect;
export type NewSettings = typeof settings.$inferInsert;
