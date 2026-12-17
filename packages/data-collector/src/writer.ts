import { sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import {
  mdCandles,
  mdFundingRates,
  mdFxRates,
  mdOrderbookSnapshots,
  mdSymbols,
  mdTickers,
  mdTrades,
  type BookSnapshot,
  type Candle,
  type FundingRate,
  type FxRate,
  type SymbolInfo,
  type Ticker,
  type Trade,
} from '@algo/contracts';
import type { Db } from './db.js';
import type { Health } from './health.js';
import type { MarketDataSink } from './sink.js';

const CHUNK = 500;
const MAX_BUFFER = 50_000;

function chunks<T>(rows: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += CHUNK) out.push(rows.slice(i, i + CHUNK));
  return out;
}

export interface WriterOptions {
  tickerSampleMs: number;
  bookSampleMs: number;
  fxSampleMs?: number;
  flushMs?: number;
}

/**
 * Buffers rows in memory and writes them in idempotent batches. Tickers and books are
 * sampled per symbol; if the DB falls behind, the oldest sampled rows are dropped first.
 */
export class Writer implements MarketDataSink {
  private symbolsBuf = new Map<string, SymbolInfo>();
  private tickers: Ticker[] = [];
  private candles = new Map<string, Candle>();
  private trades: Trade[] = [];
  private books: BookSnapshot[] = [];
  private fxRows: FxRate[] = [];
  private fundingRows: FundingRate[] = [];
  private lastFx = new Map<string, number>();
  private lastTicker = new Map<string, number>();
  private lastBook = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private flushing = false;

  constructor(
    private readonly db: Db,
    private readonly log: Logger,
    private readonly health: Health,
    private readonly opts: WriterOptions,
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.flush(), this.opts.flushMs ?? 1000);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.flush();
  }

  symbols(rows: SymbolInfo[]): void {
    for (const r of rows) this.symbolsBuf.set(`${r.exchange}:${r.symbol}`, r);
  }

  ticker(t: Ticker): void {
    const key = `${t.exchange}:${t.symbol}`;
    const last = this.lastTicker.get(key) ?? 0;
    if (t.ts - last < this.opts.tickerSampleMs) return;
    this.lastTicker.set(key, t.ts);
    this.push(this.tickers, t);
  }

  candle(c: Candle): void {
    this.candles.set(`${c.exchange}:${c.symbol}:${c.interval}:${c.openTime}`, c);
  }

  trade(t: Trade): void {
    this.push(this.trades, t);
  }

  fx(r: FxRate): void {
    const key = `${r.source}:${r.pair}`;
    const last = this.lastFx.get(key) ?? 0;
    if (r.ts - last < (this.opts.fxSampleMs ?? 60_000)) return;
    this.lastFx.set(key, r.ts);
    this.push(this.fxRows, r);
  }

  funding(r: FundingRate): void {
    this.push(this.fundingRows, r);
  }

  book(b: BookSnapshot): void {
    const key = `${b.exchange}:${b.symbol}`;
    const last = this.lastBook.get(key) ?? 0;
    if (b.ts - last < this.opts.bookSampleMs) return;
    this.lastBook.set(key, b.ts);
    this.push(this.books, b);
  }

  private push<T>(buf: T[], row: T): void {
    if (buf.length >= MAX_BUFFER) {
      buf.shift();
      this.health.dropRows(1);
    }
    buf.push(row);
  }

  async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    const symbols = [...this.symbolsBuf.values()];
    const tickers = this.tickers;
    const candles = [...this.candles.values()];
    const trades = this.trades;
    const books = this.books;
    const fxRows = this.fxRows;
    const fundingRows = this.fundingRows;
    this.symbolsBuf = new Map();
    this.tickers = [];
    this.candles = new Map();
    this.trades = [];
    this.books = [];
    this.fxRows = [];
    this.fundingRows = [];

    let rows = 0;
    try {
      for (const c of chunks(symbols)) {
        await this.db
          .insert(mdSymbols)
          .values(c)
          .onConflictDoUpdate({
            target: [mdSymbols.exchange, mdSymbols.symbol],
            set: {
              base: sql`excluded.base`,
              quote: sql`excluded.quote`,
              status: sql`excluded.status`,
              tickSize: sql`excluded.tick_size`,
              stepSize: sql`excluded.step_size`,
              minNotional: sql`excluded.min_notional`,
              updatedAt: sql`excluded.updated_at`,
            },
          });
        rows += c.length;
      }
      for (const c of chunks(tickers)) {
        await this.db.insert(mdTickers).values(c).onConflictDoNothing();
        rows += c.length;
      }
      for (const c of chunks(candles)) {
        await this.db
          .insert(mdCandles)
          .values(c)
          .onConflictDoUpdate({
            target: [mdCandles.exchange, mdCandles.symbol, mdCandles.interval, mdCandles.openTime],
            set: {
              open: sql`excluded.open`,
              high: sql`excluded.high`,
              low: sql`excluded.low`,
              close: sql`excluded.close`,
              volume: sql`excluded.volume`,
              quoteVolume: sql`excluded.quote_volume`,
              trades: sql`excluded.trades`,
              takerBuyVolume: sql`excluded.taker_buy_volume`,
            },
          });
        rows += c.length;
      }
      for (const c of chunks(trades)) {
        await this.db.insert(mdTrades).values(c).onConflictDoNothing();
        rows += c.length;
      }
      for (const c of chunks(books)) {
        await this.db.insert(mdOrderbookSnapshots).values(c).onConflictDoNothing();
        rows += c.length;
      }
      for (const c of chunks(fxRows)) {
        await this.db.insert(mdFxRates).values(c).onConflictDoNothing();
        rows += c.length;
      }
      for (const c of chunks(fundingRows)) {
        await this.db.insert(mdFundingRates).values(c).onConflictDoNothing();
        rows += c.length;
      }
      if (rows > 0) this.health.flushed(rows);
    } catch (err) {
      // Re-queue what we can; sampled/idempotent rows make a retry safe.
      this.log.error({ err }, 'flush failed, re-queueing batch');
      this.health.error('writer');
      for (const s of symbols) this.symbolsBuf.set(`${s.exchange}:${s.symbol}`, s);
      this.tickers = tickers.concat(this.tickers).slice(-MAX_BUFFER);
      for (const c of candles) this.candles.set(`${c.exchange}:${c.symbol}:${c.interval}:${c.openTime}`, c);
      this.trades = trades.concat(this.trades).slice(-MAX_BUFFER);
      this.books = books.concat(this.books).slice(-MAX_BUFFER);
      this.fxRows = fxRows.concat(this.fxRows).slice(-MAX_BUFFER);
      this.fundingRows = fundingRows.concat(this.fundingRows).slice(-MAX_BUFFER);
    } finally {
      this.flushing = false;
    }
  }
}
