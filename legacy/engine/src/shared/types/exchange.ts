import type { OrderSide } from '../enums/orderSide.js';

export interface ExchangeBalance {
  asset: string;
  free: string;
  locked: string;
}

export interface ExchangeMarket {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  status: string;
  tickSize: string;
  stepSize: string;
  minNotional: string;
}

export interface OrderBookLevel {
  price: string;
  quantity: string;
}

export interface OrderBook {
  symbol: string;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
}

export interface ExchangeTicker {
  symbol: string;
  lastPrice: string;
  highPrice: string;
  lowPrice: string;
  volume: string;
}

/** Candlestick interval supported by the kline endpoints (mapped per-exchange). */
export type KlineInterval = '1m' | '5m' | '15m' | '1h' | '4h' | '1d';

/** One OHLCV candle. All numeric fields are decimal strings; times are epoch milliseconds. */
export interface Kline {
  openTime: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  closeTime: number;
}

export interface PlaceOrderParams {
  symbol: string;
  side: OrderSide;
  type: 'LIMIT' | 'MARKET';
  quantity: string;
  price?: string;
  /** Client-generated idempotency key; the exchange echoes it so we can match/recover the order. */
  clientOrderId?: string;
}

export interface PlacedOrder {
  exchangeOrderId: string;
  symbol: string;
  status: string;
  side: OrderSide;
  price: string;
  quantity: string;
}

/** Exchange-native protective stop (SELL) that the exchange holds and triggers, protecting a long
 *  position even while the bot is offline. `stopPrice` triggers; `limitPrice` is the resting limit. */
export interface StopLossOrderParams {
  symbol: string;
  quantity: string;
  stopPrice: string;
  limitPrice: string;
  clientOrderId?: string;
}

export interface ExchangeOrderStatus {
  /** Exchange-native order status string (e.g. Binance "FILLED", Indodax "filled"). */
  status: string;
  filledQuantity: string;
  /** Exchange order id, populated when looked up by client order id (for orphan recovery). */
  exchangeOrderId?: string;
  /** Average fill price (quote per base), when the exchange reports it. */
  avgFillPrice?: string;
}
