import { index, jsonb, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';
import { systemEventLevelEnum } from './enums.js';

export const systemEvents = pgTable(
  'system_events',
  {
    id: serial('id').primaryKey(),

    level: systemEventLevelEnum('level').notNull(),
    source: text('source').notNull(),
    message: text('message').notNull(),
    metadataJson: jsonb('metadata_json'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('system_events_created_at_idx').on(table.createdAt)],
);

export type SystemEvent = typeof systemEvents.$inferSelect;
export type NewSystemEvent = typeof systemEvents.$inferInsert;
