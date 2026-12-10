export const EXCHANGE_IDS = ['binance', 'indodax'] as const;
export type ExchangeId = (typeof EXCHANGE_IDS)[number];

export const CANDLE_INTERVALS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'] as const;
export type CandleInterval = (typeof CANDLE_INTERVALS)[number];

export const INTERVAL_MS: Record<CandleInterval, number> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
  '1w': 604_800_000,
};

/**
 * Canonical symbols: Binance `BTCUSDT` (as the exchange writes it), Indodax `btc_idr`
 * (the REST `ticker_id`). Numbers are decimal strings; times are epoch milliseconds.
 */
export interface SymbolInfo {
  exchange: ExchangeId;
  symbol: string;
  base: string;
  quote: string;
  status: 'trading' | 'halted';
  tickSize: string | null;
  stepSize: string | null;
  minNotional: string | null;
  updatedAt: number;
}

export interface Ticker {
  exchange: ExchangeId;
  symbol: string;
  ts: number;
  last: string;
  bid: string | null;
  ask: string | null;
  volumeBase: string;
  volumeQuote: string;
  high: string;
  low: string;
  changePct: string | null;
}

export interface Candle {
  exchange: ExchangeId;
  symbol: string;
  interval: CandleInterval;
  openTime: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  quoteVolume: string | null;
  trades: number | null;
  takerBuyVolume: string | null;
}

export interface Trade {
  exchange: ExchangeId;
  symbol: string;
  tradeId: string;
  ts: number;
  price: string;
  qty: string;
  /** Aggressor side. */
  side: 'buy' | 'sell';
}

export type BookLevel = [price: string, qty: string];

export interface BookSnapshot {
  exchange: ExchangeId;
  symbol: string;
  ts: number;
  bids: BookLevel[];
  asks: BookLevel[];
  spreadBps: string | null;
  /** (bidQty - askQty) / (bidQty + askQty) over the stored levels, in [-1, 1]. */
  imbalance: string | null;
}

/**
 * USDT/IDR or USD/IDR conversion rate (IDR per 1 unit). `source` names where it came from:
 * `indodax:usdt_idr` (executable, mid of bid/ask) or `forex:*` (reference, treats USDT as USD).
 */
export interface FxRate {
  source: string;
  pair: 'USDT_IDR' | 'USD_IDR';
  ts: number;
  rate: string;
}

/** One perpetual-futures funding payment (public data; `rate` per funding interval, usually 8h). */
export interface FundingRate {
  exchange: 'binance_usdm';
  symbol: string;
  ts: number;
  rate: string;
}

/** Indodax REST ids drop the underscore: `btc_idr` -> `btcidr`. */
export function indodaxRestId(tickerId: string): string {
  return tickerId.replace('_', '');
}
