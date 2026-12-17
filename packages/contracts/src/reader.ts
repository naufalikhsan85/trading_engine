import type { BookSnapshot, Candle, CandleInterval, ExchangeId, FxRate, SymbolInfo, Ticker, Trade } from './market.js';

export interface TimeRange {
  /** Inclusive, epoch ms. */
  from: number;
  /** Exclusive, epoch ms. */
  to: number;
  limit?: number;
}

/** Read-only view of collected market data. The only way other plugins read `md_*`. */
export interface MarketDataReader {
  listSymbols(exchange: ExchangeId): Promise<SymbolInfo[]>;
  getCandles(exchange: ExchangeId, symbol: string, interval: CandleInterval, range: TimeRange): Promise<Candle[]>;
  getTickers(exchange: ExchangeId, symbol: string, range: TimeRange): Promise<Ticker[]>;
  getTrades(exchange: ExchangeId, symbol: string, range: TimeRange): Promise<Trade[]>;
  getBookSnapshots(exchange: ExchangeId, symbol: string, range: TimeRange): Promise<BookSnapshot[]>;
  latestTicker(exchange: ExchangeId, symbol: string): Promise<Ticker | null>;
  /** Latest USDT/IDR or USD/IDR rate; pass a source (`indodax:usdt_idr`, `forex:frankfurter`) or omit for any. */
  latestFxRate(source?: string): Promise<FxRate | null>;
  getFxRates(source: string, range: TimeRange): Promise<FxRate[]>;
}
