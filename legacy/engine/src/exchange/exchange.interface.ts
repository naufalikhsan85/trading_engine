import type { ExchangeName } from '../shared/enums/exchange.js';
import type { OrderSide } from '../shared/enums/orderSide.js';
import type {
  ExchangeBalance,
  ExchangeMarket,
  ExchangeOrderStatus,
  ExchangeTicker,
  Kline,
  KlineInterval,
  OrderBook,
  PlaceOrderParams,
  PlacedOrder,
  StopLossOrderParams,
} from '../shared/types/exchange.js';

export interface Exchange {
  readonly name: ExchangeName;
  ping(): Promise<boolean>;
  getBalances(): Promise<ExchangeBalance[]>;
  getMarkets(): Promise<ExchangeMarket[]>;
  getOrderBook(symbol: string, limit?: number): Promise<OrderBook>;
  getTicker(symbol: string): Promise<ExchangeTicker>;
  /** Historical OHLCV candles, oldest first. Foundation for indicators and the backtest engine. */
  getKlines(symbol: string, interval: KlineInterval, limit?: number): Promise<Kline[]>;
  placeOrder(params: PlaceOrderParams): Promise<PlacedOrder>;
  /**
   * Places an exchange-native protective stop (SELL) that the exchange holds and triggers on its own,
   * so a long position stays protected even when the bot is offline. Optional — only exchanges that
   * support stop orders implement it (Binance yes; Indodax no).
   */
  placeStopLossOrder?(params: StopLossOrderParams): Promise<PlacedOrder>;
  cancelOrder(symbol: string, exchangeOrderId: string, side?: OrderSide): Promise<void>;
  getOrderStatus(symbol: string, exchangeOrderId: string, side?: OrderSide): Promise<ExchangeOrderStatus>;
  /**
   * Looks up an order by the client-generated idempotency key. Used during boot recovery to find
   * orders that may have been placed on the exchange before a crash interrupted the local DB write.
   * Returns undefined if the exchange has no such order. May be unsupported on some exchanges.
   */
  getOrderByClientId?(symbol: string, clientOrderId: string, side?: OrderSide): Promise<ExchangeOrderStatus | undefined>;
}
