import { mdCandles, mdFundingRates, mdFxRates, mdSymbols } from '@algo/contracts';
import type { Candle, CandleInterval, ExchangeId, FxRate, MarketDataReader, SymbolInfo, TimeRange } from '@algo/contracts';
import { and, asc, desc, eq, gte, lt } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

/** The slice of MarketDataReader the strategy stage needs (daily candles, symbols, FX). */
export type CandleReader = Pick<MarketDataReader, 'listSymbols' | 'getCandles' | 'latestFxRate' | 'getFxRates'>;

/** Perpetual funding events (public Binance data stored by the collector). */
export type FundingReader = (from: number, to: number) => Promise<{ symbol: string; ts: number; rate: number }[]>;

export function createPgReader(databaseUrl: string): { reader: CandleReader; funding: FundingReader; close: () => Promise<void> } {
  // Read-only by intent: the strategy never writes md_* (a DB role without INSERT enforces it).
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 3, options: '-c default_transaction_read_only=on' });
  const db = drizzle(pool);

  const reader: CandleReader = {
    async listSymbols(exchange: ExchangeId): Promise<SymbolInfo[]> {
      const rows = await db.select().from(mdSymbols).where(eq(mdSymbols.exchange, exchange));
      return rows.map((r) => ({
        exchange: r.exchange as ExchangeId,
        symbol: r.symbol,
        base: r.base,
        quote: r.quote,
        status: r.status === 'trading' ? 'trading' : 'halted',
        tickSize: r.tickSize,
        stepSize: r.stepSize,
        minNotional: r.minNotional,
        updatedAt: r.updatedAt,
      }));
    },

    async getCandles(exchange, symbol, interval: CandleInterval, range: TimeRange): Promise<Candle[]> {
      const q = db
        .select()
        .from(mdCandles)
        .where(
          and(
            eq(mdCandles.exchange, exchange),
            eq(mdCandles.symbol, symbol),
            eq(mdCandles.interval, interval),
            gte(mdCandles.openTime, range.from),
            lt(mdCandles.openTime, range.to),
          ),
        )
        .orderBy(asc(mdCandles.openTime));
      const rows = await (range.limit ? q.limit(range.limit) : q);
      return rows.map((r) => ({
        exchange: r.exchange as ExchangeId,
        symbol: r.symbol,
        interval: r.interval as CandleInterval,
        openTime: r.openTime,
        open: r.open,
        high: r.high,
        low: r.low,
        close: r.close,
        volume: r.volume,
        quoteVolume: r.quoteVolume,
        trades: r.trades,
        takerBuyVolume: r.takerBuyVolume,
      }));
    },

    async latestFxRate(source?: string): Promise<FxRate | null> {
      const q = db.select().from(mdFxRates);
      const rows = await (source ? q.where(eq(mdFxRates.source, source)) : q).orderBy(desc(mdFxRates.ts)).limit(1);
      const r = rows[0];
      return r ? { source: r.source, pair: r.pair as FxRate['pair'], ts: r.ts, rate: r.rate } : null;
    },

    async getFxRates(source: string, range: TimeRange): Promise<FxRate[]> {
      const rows = await db
        .select()
        .from(mdFxRates)
        .where(and(eq(mdFxRates.source, source), gte(mdFxRates.ts, range.from), lt(mdFxRates.ts, range.to)))
        .orderBy(asc(mdFxRates.ts));
      return rows.map((r) => ({ source: r.source, pair: r.pair as FxRate['pair'], ts: r.ts, rate: r.rate }));
    },
  };

  const funding: FundingReader = async (from, to) => {
    const rows = await db
      .select()
      .from(mdFundingRates)
      .where(and(eq(mdFundingRates.exchange, 'binance_usdm'), gte(mdFundingRates.ts, from), lt(mdFundingRates.ts, to)))
      .orderBy(asc(mdFundingRates.ts));
    return rows.map((r) => ({ symbol: r.symbol, ts: r.ts, rate: Number(r.rate) }));
  };

  return { reader, funding, close: () => pool.end() };
}

/** Closing prices per symbol, oldest first, for one interval; skips symbols with no bars. */
export async function loadCloses(
  reader: CandleReader,
  exchange: ExchangeId,
  symbols: readonly string[],
  interval: CandleInterval,
  range: TimeRange,
): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>();
  for (const symbol of symbols) {
    const candles = await reader.getCandles(exchange, symbol, interval, range);
    if (candles.length) out.set(symbol, candles.map((c) => Number(c.close)));
  }
  return out;
}
