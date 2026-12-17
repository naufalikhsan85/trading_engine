import { index, numeric, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';
import { exchangeEnum, orderSideEnum, positionStatusEnum, tradingModeEnum } from './enums.js';

export const positions = pgTable(
  'positions',
  {
    id: serial('id').primaryKey(),

    mode: tradingModeEnum('mode').notNull().default('PAPER'),

    exchange: exchangeEnum('exchange').notNull(),
    symbol: text('symbol').notNull(),
    side: orderSideEnum('side').notNull(),

    entryPrice: numeric('entry_price', { precision: 20, scale: 8 }).notNull(),
    exitPrice: numeric('exit_price', { precision: 20, scale: 8 }),

    quantity: numeric('quantity', { precision: 20, scale: 8 }).notNull(),

    realizedPnl: numeric('realized_pnl', { precision: 20, scale: 8 }).notNull().default('0'),
    /** Realized PnL converted to USDT at CLOSE time and frozen, so portfolio equity doesn't drift
     *  with later FX moves (a locked-in IDR profit must not change because USDT/IDR moved). */
    realizedPnlUsdt: numeric('realized_pnl_usdt', { precision: 20, scale: 8 }).notNull().default('0'),
    unrealizedPnl: numeric('unrealized_pnl', { precision: 20, scale: 8 }).notNull().default('0'),

    status: positionStatusEnum('status').notNull().default('OPEN'),

    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp('closed_at', { withTimezone: true }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('positions_status_idx').on(table.status),
    index('positions_symbol_idx').on(table.symbol),
  ],
);

export type Position = typeof positions.$inferSelect;
export type NewPosition = typeof positions.$inferInsert;
