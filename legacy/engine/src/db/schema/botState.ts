import { boolean, integer, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';

/** Singleton table (always a single row, id=1) holding the bot's pause/kill-switch state. */
export const botState = pgTable('bot_state', {
  id: serial('id').primaryKey(),

  isPaused: boolean('is_paused').notNull().default(false),
  pauseReason: text('pause_reason'),

  killSwitchTriggered: boolean('kill_switch_triggered').notNull().default(false),
  consecutiveLosses: integer('consecutive_losses').notNull().default(0),

  /** Liveness heartbeat: updated each execution cycle. A stale value means the bot (and its
   * software-side stop-losses) was offline — used to detect/alert on unprotected downtime. */
  lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true }),

  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type BotState = typeof botState.$inferSelect;
export type NewBotState = typeof botState.$inferInsert;
