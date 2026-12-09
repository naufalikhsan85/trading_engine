import type { Candle, CandleInterval, SymbolInfo, Ticker, Trade, BookLevel } from '@algo/contracts';

const EX = 'binance' as const;

interface RawFilter {
  filterType: string;
  tickSize?: string;
  stepSize?: string;
  minNotional?: string;
}
interface RawSymbol {
  symbol: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  isSpotTradingAllowed?: boolean;
  filters: RawFilter[];
}

export function parseExchangeInfo(body: { symbols: RawSymbol[] }, now: number): SymbolInfo[] {
  return body.symbols
    .filter((s) => s.isSpotTradingAllowed !== false)
    .map((s) => {
      const price = s.filters.find((f) => f.filterType === 'PRICE_FILTER');
      const lot = s.filters.find((f) => f.filterType === 'LOT_SIZE');
      const notional = s.filters.find((f) => f.filterType === 'NOTIONAL' || f.filterType === 'MIN_NOTIONAL');
      return {
        exchange: EX,
        symbol: s.symbol,
        base: s.baseAsset,
        quote: s.quoteAsset,
        status: s.status === 'TRADING' ? 'trading' : 'halted',
        tickSize: price?.tickSize ?? null,
        stepSize: lot?.stepSize ?? null,
        minNotional: notional?.minNotional ?? null,
        updatedAt: now,
      } satisfies SymbolInfo;
    });
}

/** REST `GET /api/v3/klines` row. */
export type RawKlineRow = [number, string, string, string, string, string, number, string, number, string, string, string];

export function parseKlineRow(symbol: string, interval: CandleInterval, r: RawKlineRow): Candle {
  return {
    exchange: EX,
    symbol,
    interval,
    openTime: r[0],
    open: r[1],
    high: r[2],
    low: r[3],
    close: r[4],
    volume: r[5],
    quoteVolume: r[7],
    trades: r[8],
    takerBuyVolume: r[9],
  };
}

export interface WsKlineEvent {
  e: 'kline';
  s: string;
  k: { t: number; T: number; i: string; o: string; c: string; h: string; l: string; v: string; n: number; x: boolean; q: string; V: string };
}

/** Only closed bars are returned: the open bar is still moving and would be stored half-finished. */
export function parseWsKline(ev: WsKlineEvent): Candle | null {
  if (!ev.k.x) return null;
  return {
    exchange: EX,
    symbol: ev.s,
    interval: ev.k.i as CandleInterval,
    openTime: ev.k.t,
    open: ev.k.o,
    high: ev.k.h,
    low: ev.k.l,
    close: ev.k.c,
    volume: ev.k.v,
    quoteVolume: ev.k.q,
    trades: ev.k.n,
    takerBuyVolume: ev.k.V,
  };
}

export interface WsAggTradeEvent {
  e: 'aggTrade';
  s: string;
  a: number;
  p: string;
  q: string;
  T: number;
  /** Buyer is the maker, i.e. the aggressor sold. */
  m: boolean;
}

export function parseWsAggTrade(ev: WsAggTradeEvent): Trade {
  return {
    exchange: EX,
    symbol: ev.s,
    tradeId: String(ev.a),
    ts: ev.T,
    price: ev.p,
    qty: ev.q,
    side: ev.m ? 'sell' : 'buy',
  };
}

export interface WsTickerEvent {
  e: '24hrTicker';
  E: number;
  s: string;
  P: string;
  c: string;
  b?: string;
  a?: string;
  h: string;
  l: string;
  v: string;
  q: string;
}

export function parseWsTicker(ev: WsTickerEvent): Ticker {
  return {
    exchange: EX,
    symbol: ev.s,
    ts: ev.E,
    last: ev.c,
    bid: ev.b ?? null,
    ask: ev.a ?? null,
    volumeBase: ev.v,
    volumeQuote: ev.q,
    high: ev.h,
    low: ev.l,
    changePct: ev.P,
  };
}

export interface WsPartialDepth {
  lastUpdateId: number;
  bids: BookLevel[];
  asks: BookLevel[];
}

/** Symbol of a combined-stream name, upper-cased: `btcusdt@depth20@1000ms` -> `BTCUSDT`. */
export function symbolFromStream(stream: string): string {
  return (stream.split('@')[0] ?? '').toUpperCase();
}
