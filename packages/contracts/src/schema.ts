import { bigint, index, integer, jsonb, numeric, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';

const ms = (name: string) => bigint(name, { mode: 'number' });

export const mdSymbols = pgTable(
  'md_symbols',
  {
    exchange: text('exchange').notNull(),
    symbol: text('symbol').notNull(),
    base: text('base').notNull(),
    quote: text('quote').notNull(),
    status: text('status').notNull(),
    tickSize: numeric('tick_size'),
    stepSize: numeric('step_size'),
    minNotional: numeric('min_notional'),
    updatedAt: ms('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.exchange, t.symbol] })],
);

export const mdTickers = pgTable(
  'md_tickers',
  {
    exchange: text('exchange').notNull(),
    symbol: text('symbol').notNull(),
    ts: ms('ts').notNull(),
    last: numeric('last').notNull(),
    bid: numeric('bid'),
    ask: numeric('ask'),
    volumeBase: numeric('volume_base').notNull(),
    volumeQuote: numeric('volume_quote').notNull(),
    high: numeric('high').notNull(),
    low: numeric('low').notNull(),
    changePct: numeric('change_pct'),
  },
  (t) => [primaryKey({ columns: [t.exchange, t.symbol, t.ts] }), index('md_tickers_ts_idx').on(t.ts)],
);

export const mdFxRates = pgTable(
  'md_fx_rates',
  {
    source: text('source').notNull(),
    pair: text('pair').notNull(),
    ts: ms('ts').notNull(),
    rate: numeric('rate').notNull(),
  },
  (t) => [primaryKey({ columns: [t.source, t.pair, t.ts] }), index('md_fx_ts_idx').on(t.ts)],
);

export const mdCandles = pgTable(
  'md_candles',
  {
    exchange: text('exchange').notNull(),
    symbol: text('symbol').notNull(),
    interval: text('interval').notNull(),
    openTime: ms('open_time').notNull(),
    open: numeric('open').notNull(),
    high: numeric('high').notNull(),
    low: numeric('low').notNull(),
    close: numeric('close').notNull(),
    volume: numeric('volume').notNull(),
    quoteVolume: numeric('quote_volume'),
    trades: integer('trades'),
    takerBuyVolume: numeric('taker_buy_volume'),
  },
  (t) => [primaryKey({ columns: [t.exchange, t.symbol, t.interval, t.openTime] })],
);

export const mdTrades = pgTable(
  'md_trades',
  {
    exchange: text('exchange').notNull(),
    symbol: text('symbol').notNull(),
    tradeId: text('trade_id').notNull(),
    ts: ms('ts').notNull(),
    price: numeric('price').notNull(),
    qty: numeric('qty').notNull(),
    side: text('side').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.exchange, t.symbol, t.tradeId] }),
    index('md_trades_sym_ts_idx').on(t.exchange, t.symbol, t.ts),
    index('md_trades_ts_idx').on(t.ts),
  ],
);

export const mdOrderbookSnapshots = pgTable(
  'md_orderbook_snapshots',
  {
    exchange: text('exchange').notNull(),
    symbol: text('symbol').notNull(),
    ts: ms('ts').notNull(),
    bids: jsonb('bids').$type<[string, string][]>().notNull(),
    asks: jsonb('asks').$type<[string, string][]>().notNull(),
    spreadBps: numeric('spread_bps'),
    imbalance: numeric('imbalance'),
  },
  (t) => [
    primaryKey({ columns: [t.exchange, t.symbol, t.ts] }),
    index('md_book_ts_idx').on(t.ts),
  ],
);

/** Perpetual-futures funding rates (public data, used as a crowding signal; nothing here is traded). */
export const mdFundingRates = pgTable(
  'md_funding_rates',
  {
    exchange: text('exchange').notNull(),
    symbol: text('symbol').notNull(),
    ts: ms('ts').notNull(),
    rate: numeric('rate').notNull(),
  },
  (t) => [primaryKey({ columns: [t.exchange, t.symbol, t.ts] }), index('md_funding_ts_idx').on(t.ts)],
);

/**
 * "What is trending" snapshots from public sources (information only, collected to test later whether attention
 * leads or lags price; nothing here is traded). One row per listed item per snapshot.
 */
export const mdTrending = pgTable(
  'md_trending',
  {
    source: text('source').notNull(),
    ts: ms('ts').notNull(),
    kind: text('kind').notNull(),
    rank: integer('rank').notNull(),
    symbol: text('symbol').notNull(),
    name: text('name').notNull(),
    marketCapRank: integer('market_cap_rank'),
  },
  (t) => [primaryKey({ columns: [t.source, t.ts, t.kind, t.rank] }), index('md_trending_ts_idx').on(t.ts)],
);
