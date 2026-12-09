import { index, integer, numeric, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';
import { exchangeEnum, orderSideEnum, tradingModeEnum } from './enums.js';

export const fills = pgTable(
  'fills',
  {
    id: serial('id').primaryKey(),

    mode: tradingModeEnum('mode').notNull().default('PAPER'),

    exchange: exchangeEnum('exchange').notNull(),
    exchangeTradeId: text('exchange_trade_id'),

    orderId: integer('order_id').notNull(),

    symbol: text('symbol').notNull(),
    side: orderSideEnum('side').notNull(),

    price: numeric('price', { precision: 20, scale: 8 }).notNull(),
    quantity: numeric('quantity', { precision: 20, scale: 8 }).notNull(),

    fee: numeric('fee', { precision: 20, scale: 8 }).notNull().default('0'),
    feeAsset: text('fee_asset').notNull(),

    executedAt: timestamp('executed_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('fills_order_id_idx').on(table.orderId)],
);

export type Fill = typeof fills.$inferSelect;
export type NewFill = typeof fills.$inferInsert;
