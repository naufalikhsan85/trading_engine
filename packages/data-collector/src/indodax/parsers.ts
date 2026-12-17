import type { BookLevel, Candle, CandleInterval, SymbolInfo, Ticker, Trade } from '@algo/contracts';

const EX = 'indodax' as const;

/**
 * Indodax docs claim milliseconds but most public payloads carry seconds. Anything below
 * 1e11 (year 5138 in seconds, 1973 in ms) is treated as seconds.
 */
export function toMs(t: number | string): number {
  const n = Number(t);
  return n < 1e11 ? Math.round(n * 1000) : Math.round(n);
}

const truthy = (v: unknown): boolean => v === 1 || v === '1' || v === true;

export interface RawPair {
  id: string;
  ticker_id: string;
  base_currency: string;
  traded_currency: string;
  quantity_increment?: string;
  trade_min_base_currency?: number | string;
  is_maintenance?: number | string | boolean;
  is_market_suspended?: number | string | boolean;
}

export function parsePairs(pairs: RawPair[], priceIncrements: Record<string, string>, now: number): SymbolInfo[] {
  return pairs.map((p) => ({
    exchange: EX,
    symbol: p.ticker_id,
    base: p.traded_currency.toLowerCase(),
    quote: p.base_currency.toLowerCase(),
    status: truthy(p.is_maintenance) || truthy(p.is_market_suspended) ? 'halted' : 'trading',
    tickSize: priceIncrements[p.ticker_id] ?? null,
    stepSize: p.quantity_increment ?? null,
    minNotional: p.trade_min_base_currency !== undefined ? String(p.trade_min_base_currency) : null,
    updatedAt: now,
  }));
}

/** `/api/ticker_all` and `/api/summaries` ticker rows: volumes are keyed `vol_<currency>`. */
export type RawTicker = Record<string, string | number | undefined> & {
  last: string;
  buy?: string;
  sell?: string;
  high: string;
  low: string;
  server_time?: number | string;
};

export function parseTickerAll(
  tickers: Record<string, RawTicker>,
  symbols: Map<string, SymbolInfo>,
  fallbackTs: number,
): Ticker[] {
  const out: Ticker[] = [];
  for (const [tickerId, t] of Object.entries(tickers)) {
    const info = symbols.get(tickerId);
    if (!info) continue;
    out.push({
      exchange: EX,
      symbol: tickerId,
      ts: t.server_time !== undefined ? toMs(t.server_time) : fallbackTs,
      last: String(t.last),
      bid: t.buy !== undefined ? String(t.buy) : null,
      ask: t.sell !== undefined ? String(t.sell) : null,
      volumeBase: String(t[`vol_${info.base}`] ?? '0'),
      volumeQuote: String(t[`vol_${info.quote}`] ?? '0'),
      high: String(t.high),
      low: String(t.low),
      changePct: null,
    });
  }
  return out;
}

export function parseDepth(body: { buy?: [string | number, string | number][]; sell?: [string | number, string | number][] }): {
  bids: BookLevel[];
  asks: BookLevel[];
} {
  const lv = (rows: [string | number, string | number][] | undefined): BookLevel[] =>
    (rows ?? []).map(([p, q]) => [String(p), String(q)]);
  const bids = lv(body.buy).sort((a, b) => Number(b[0]) - Number(a[0]));
  const asks = lv(body.sell).sort((a, b) => Number(a[0]) - Number(b[0]));
  return { bids, asks };
}

export interface RawTrade {
  date: string | number;
  price: string | number;
  amount: string | number;
  tid: string | number;
  type: string;
}

export function parseTrades(symbol: string, rows: RawTrade[]): Trade[] {
  return rows.map((r) => ({
    exchange: EX,
    symbol,
    tradeId: String(r.tid),
    ts: toMs(r.date),
    price: String(r.price),
    qty: String(r.amount),
    side: r.type === 'sell' ? 'sell' : 'buy',
  }));
}

/** `tf` values accepted by `/tradingview/history_v2`; 5m and 3d are not offered as candle intervals here. */
export const INDODAX_TF: Partial<Record<CandleInterval, string>> = {
  '1m': '1',
  '15m': '15',
  '30m': '30',
  '1h': '60',
  '4h': '240',
  '1d': '1D',
  '1w': '1W',
};

export interface RawHistoryRow {
  Time: number | string;
  Open: number | string;
  High: number | string;
  Low: number | string;
  Close: number | string;
  Volume: number | string;
}

export function parseHistory(symbol: string, interval: CandleInterval, rows: RawHistoryRow[]): Candle[] {
  return rows.map((r) => ({
    exchange: EX,
    symbol,
    interval,
    openTime: toMs(r.Time),
    open: String(r.Open),
    high: String(r.High),
    low: String(r.Low),
    close: String(r.Close),
    volume: String(r.Volume),
    quoteVolume: null,
    trades: null,
    takerBuyVolume: null,
  }));
}
