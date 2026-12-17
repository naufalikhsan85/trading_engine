import { index, integer, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';

export const positionEvents = pgTable(
  'position_events',
  {
    id: serial('id').primaryKey(),

    positionId: integer('position_id').notNull(),
    eventType: text('event_type').notNull(),
    message: text('message').notNull(),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('position_events_position_id_idx').on(table.positionId)],
);

export type PositionEvent = typeof positionEvents.$inferSelect;
export type NewPositionEvent = typeof positionEvents.$inferInsert;
