import type { Dec, DecInput } from '../portfolio/money.js';

/** Order book snapshot (bids best-first descending, asks best-first ascending). Prices in IDR. */
export interface OrderBook {
  symbol: string;
  bids: readonly (readonly [DecInput, DecInput])[];
  asks: readonly (readonly [DecInput, DecInput])[];
  /** Epoch ms of the snapshot. */
  at: number;
}

/** Spec 12 `OrderIntent`: the only thing the execution layer accepts. Venue is fixed to indodax. */
export interface OrderIntent {
  venue: 'indodax';
  symbol: string;
  side: 'buy' | 'sell';
  type: 'limit';
  quantity: Dec;
  limitPrice: Dec;
  /** Idempotency key: the same id never creates a second order. */
  clientOrderId: string;
  strategyId: string;
  /** Epoch ms after which a resting order must be treated as expired. */
  expiresAt: number;
}

export type OrderStatus = 'open' | 'partially_filled' | 'filled' | 'cancelled' | 'rejected' | 'expired';
export const TERMINAL: ReadonlySet<OrderStatus> = new Set(['filled', 'cancelled', 'rejected', 'expired']);

/** Spec 12 `ExchangeOrder`. Fill figures are CUMULATIVE as exchanges report them. */
export interface ExchangeOrder {
  clientOrderId: string;
  exchangeOrderId: string;
  symbol: string;
  side: 'buy' | 'sell';
  status: OrderStatus;
  requestedQty: Dec;
  limitPrice: Dec;
  filledQty: Dec;
  /** Cumulative executed IDR notional (sum of price*qty over fills). */
  executedQuote: Dec;
  /** Cumulative fee in IDR. TODO(verify against Indodax docs): real fee currency may be the base asset. */
  feeIdr: Dec;
  rejectReason?: string;
  createdAt: number;
  updatedAt: number;
}

export interface VenueBalances {
  idrFree: Dec;
  idrLocked: Dec;
  assets: ReadonlyMap<string, { free: Dec; locked: Dec }>;
}

/** Request may or may not have reached the exchange: the order state is UNKNOWN until reconciled. */
export class VenueTimeoutError extends Error {}
/** Request definitely did not reach / was refused by the transport (safe to treat as not placed). */
export class VenueUnavailableError extends Error {}

/**
 * The execution capability. Only the Indodax adapter (and the paper simulator standing in for it) may
 * implement this. Market-data-only providers have a different, order-free interface by design.
 */
export interface ExecutionVenue {
  placeOrder(intent: OrderIntent): Promise<ExchangeOrder>;
  cancelOrder(clientOrderId: string): Promise<ExchangeOrder | null>;
  /** null = the venue has no such order. */
  fetchOrder(clientOrderId: string): Promise<ExchangeOrder | null>;
  openOrders(): Promise<ExchangeOrder[]>;
  balances(): Promise<VenueBalances>;
}
