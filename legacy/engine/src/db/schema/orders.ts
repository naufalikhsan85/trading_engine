import { index, jsonb, numeric, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';
import { exchangeEnum, orderSideEnum, orderStatusEnum, tradingModeEnum } from './enums.js';

export const orders = pgTable(
  'orders',
  {
    id: serial('id').primaryKey(),

    mode: tradingModeEnum('mode').notNull().default('PAPER'),

    exchange: exchangeEnum('exchange').notNull(),
    exchangeOrderId: text('exchange_order_id'),
    /** Client-generated idempotency key sent to the exchange, used to recover orphan orders after a crash. */
    clientOrderId: text('client_order_id'),

    symbol: text('symbol').notNull(),
    side: orderSideEnum('side').notNull(),

    price: numeric('price', { precision: 20, scale: 8 }).notNull(),
    quantity: numeric('quantity', { precision: 20, scale: 8 }).notNull(),
    filledQuantity: numeric('filled_quantity', { precision: 20, scale: 8 }).notNull().default('0'),

    status: orderStatusEnum('status').notNull().default('PENDING'),

    /** Decision context captured at order-creation time, used to build the trade journal once filled. */
    metadataJson: jsonb('metadata_json'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('orders_exchange_order_id_idx').on(table.exchangeOrderId),
    index('orders_client_order_id_idx').on(table.clientOrderId),
    index('orders_status_idx').on(table.status),
  ],
);

export type Order = typeof orders.$inferSelect;
export type NewOrder = typeof orders.$inferInsert;
