import type { Decimal } from 'decimal.js';
import type {
  Balance,
  ExchangeOrder,
  ExecutionCb,
  MarketCb,
  OrderbookDepth,
  OrderIntent,
  SymbolFilters,
  Ticker24hr,
} from '../types.js';

export interface Exchange {
  getBalances(): Promise<Balance[]>;
  getSymbolFilters(symbol: string): Promise<SymbolFilters>;
  placeMakerOrder(intent: OrderIntent): Promise<ExchangeOrder>;
  /** Round price/qty to the symbol's tick/step size without placing an order. */
  roundOrder(intent: OrderIntent): Promise<{ price: Decimal; qty: Decimal }>;
  cancelOrder(symbol: string, clientOrderId: string): Promise<void>;
  cancelAllOrders(symbol: string): Promise<void>;
  getOpenOrders(symbol: string): Promise<ExchangeOrder[]>;
  getTickers24hr(): Promise<Ticker24hr[]>;
  getOrderbookDepth(symbol: string, limit?: number): Promise<OrderbookDepth>;

  subscribeMarket(symbols: string[], cb: MarketCb): Promise<void>;
  subscribeUserData(cb: ExecutionCb): Promise<void>;

  onWsStatus(cb: (connected: boolean) => void): void;
}
