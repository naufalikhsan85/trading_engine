import 'dotenv/config';
import { z } from 'zod';
import { CANDLE_INTERVALS, EXCHANGE_IDS, type CandleInterval, type ExchangeId } from '@algo/contracts';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const csv = (def: string) =>
  z
    .string()
    .default(def)
    .transform((s) =>
      s
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
    );

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  NODE_ENV: z.string().default('production'),

  MARKETDATA_ENABLED: bool.prefault('true'),
  MARKETDATA_EXCHANGES: csv('binance,indodax'),
  MARKETDATA_BINANCE_SYMBOLS: csv('ALL'),
  MARKETDATA_BINANCE_QUOTES: csv('USDT'),
  MARKETDATA_INDODAX_SYMBOLS: csv('ALL'),
  MARKETDATA_INDODAX_QUOTES: csv('idr'),
  MARKETDATA_FOCUS_SYMBOLS: csv(''),
  MARKETDATA_FOCUS_OVERLAP: bool.prefault('false'),
  MARKETDATA_BACKFILL: csv(''),
  MARKETDATA_FX_ENABLED: bool.prefault('true'),
  MARKETDATA_FX_POLL_MS: z.coerce.number().int().min(60_000).default(600_000),
  BINANCE_WS_ROTATE_MS: z.coerce.number().int().min(10_000).default(23 * 3_600_000),
  MARKETDATA_INTERVALS: csv('1m,5m,15m,1h,4h,1d'),
  MARKETDATA_RETENTION_DAYS: z.coerce.number().positive().default(7),
  /** Order book snapshots and trades (small, needed for execution research); defaults to MARKETDATA_RETENTION_DAYS. */
  MARKETDATA_BOOK_TRADES_RETENTION_DAYS: z.coerce.number().positive().optional(),
  /** Sub-hour candles (1m/5m/15m) older than this are deleted; 0 = keep forever. Hourly and up are always kept. */
  MARKETDATA_INTRADAY_CANDLE_RETENTION_DAYS: z.coerce.number().min(0).default(0),
  MARKETDATA_TICKER_SAMPLE_MS: z.coerce.number().int().positive().default(10_000),
  MARKETDATA_BOOK_SAMPLE_MS: z.coerce.number().int().positive().default(5_000),

  BINANCE_REST_URL: z.url().default('https://data-api.binance.vision'),
  BINANCE_WS_URL: z.string().default('wss://data-stream.binance.vision'),
  BINANCE_FAPI_URL: z.url().default('https://fapi.binance.com'),
  /** Daily job: 1d candles for every Indodax IDR pair + Binance spot volume and perp funding for the same coins. */
  MARKETDATA_WIDE_DAILY: bool.prefault('false'),
  MARKETDATA_TRENDING: bool.prefault('false'),
  /** Every 4 h: 4h candles of the top Indodax IDR pairs, for the paper-only 4-hour lane. */
  MARKETDATA_WIDE_4H: bool.prefault('false'),
  /** Order books of the top IDR pairs outside the focus list, every 5 minutes (for the "Biaya nyata" report). */
  MARKETDATA_WIDE_BOOKS: bool.prefault('false'),
  /** Minutes after 00:00 UTC when the daily job may start (the daily bar must have closed). */
  MARKETDATA_WIDE_DAILY_MINUTE: z.coerce.number().int().min(1).max(600).default(10),
  BINANCE_WEIGHT_BUDGET_PER_MIN: z.coerce.number().int().positive().max(6000).default(3000),

  INDODAX_REQ_BUDGET_PER_MIN: z.coerce.number().int().positive().max(180).default(150),
  INDODAX_TICKER_MS: z.coerce.number().int().min(1000).default(5_000),
  INDODAX_DEPTH_MS: z.coerce.number().int().min(1000).default(15_000),
  INDODAX_TRADES_MS: z.coerce.number().int().min(1000).default(20_000),

  HEALTH_PORT: z.coerce.number().int().min(0).default(0),
});

export interface CollectorConfig {
  databaseUrl: string;
  logLevel: string;
  pretty: boolean;
  enabled: boolean;
  exchanges: ExchangeId[];
  binance: {
    symbols: string[];
    quotes: string[];
    restUrl: string;
    wsUrl: string;
    fapiUrl: string;
    weightBudgetPerMin: number;
  };
  wideDaily: { enabled: boolean; minuteUtc: number };
  trending: boolean;
  wide4h: boolean;
  wideBooks: boolean;
  indodax: {
    symbols: string[];
    quotes: string[];
    reqBudgetPerMin: number;
    tickerMs: number;
    depthMs: number;
    tradesMs: number;
  };
  focus: Set<string>;
  focusOverlap: boolean;
  /** Days of history to fetch per interval, e.g. `{ '1h': 90 }`. Empty = no backfill. */
  backfill: Partial<Record<CandleInterval, number>>;
  fx: { enabled: boolean; pollMs: number };
  wsRotateMs: number;
  intervals: CandleInterval[];
  retentionDays: number;
  bookTradesRetentionDays: number;
  intradayCandleRetentionDays: number;
  tickerSampleMs: number;
  bookSampleMs: number;
  healthPort: number;
}

export function parseConfig(env: Record<string, string | undefined>): CollectorConfig {
  const e = envSchema.parse(env);

  for (const x of e.MARKETDATA_EXCHANGES) {
    if (!(EXCHANGE_IDS as readonly string[]).includes(x)) throw new Error(`Unknown exchange in MARKETDATA_EXCHANGES: ${x}`);
  }
  for (const x of e.MARKETDATA_INTERVALS) {
    if (!(CANDLE_INTERVALS as readonly string[]).includes(x)) throw new Error(`Unknown interval in MARKETDATA_INTERVALS: ${x}`);
  }

  const backfill: Partial<Record<CandleInterval, number>> = {};
  for (const entry of e.MARKETDATA_BACKFILL) {
    const [iv, d] = entry.split(':');
    const days = Number(d);
    if (!iv || !(CANDLE_INTERVALS as readonly string[]).includes(iv) || !(days > 0)) {
      throw new Error(`Bad MARKETDATA_BACKFILL entry "${entry}", expected <interval>:<days> e.g. 1h:90`);
    }
    backfill[iv as CandleInterval] = days;
  }

  return {
    databaseUrl: e.DATABASE_URL,
    logLevel: e.LOG_LEVEL,
    pretty: e.NODE_ENV === 'development',
    enabled: e.MARKETDATA_ENABLED,
    exchanges: e.MARKETDATA_EXCHANGES as ExchangeId[],
    binance: {
      symbols: e.MARKETDATA_BINANCE_SYMBOLS.map((s) => (s.toUpperCase() === 'ALL' ? 'ALL' : s.toUpperCase())),
      quotes: e.MARKETDATA_BINANCE_QUOTES.map((q) => q.toUpperCase()),
      restUrl: e.BINANCE_REST_URL.replace(/\/$/, ''),
      wsUrl: e.BINANCE_WS_URL.replace(/\/$/, ''),
      fapiUrl: e.BINANCE_FAPI_URL.replace(/\/$/, ''),
      weightBudgetPerMin: e.BINANCE_WEIGHT_BUDGET_PER_MIN,
    },
    indodax: {
      symbols: e.MARKETDATA_INDODAX_SYMBOLS.map((s) => (s.toUpperCase() === 'ALL' ? 'ALL' : s.toLowerCase())),
      quotes: e.MARKETDATA_INDODAX_QUOTES.map((q) => q.toLowerCase()),
      reqBudgetPerMin: e.INDODAX_REQ_BUDGET_PER_MIN,
      tickerMs: e.INDODAX_TICKER_MS,
      depthMs: e.INDODAX_DEPTH_MS,
      tradesMs: e.INDODAX_TRADES_MS,
    },
    focus: new Set(e.MARKETDATA_FOCUS_SYMBOLS.map((s) => (s.includes('_') ? s.toLowerCase() : s.toUpperCase()))),
    focusOverlap: e.MARKETDATA_FOCUS_OVERLAP,
    backfill,
    fx: { enabled: e.MARKETDATA_FX_ENABLED, pollMs: e.MARKETDATA_FX_POLL_MS },
    wideDaily: { enabled: e.MARKETDATA_WIDE_DAILY, minuteUtc: e.MARKETDATA_WIDE_DAILY_MINUTE },
    trending: e.MARKETDATA_TRENDING,
    wide4h: e.MARKETDATA_WIDE_4H,
    wideBooks: e.MARKETDATA_WIDE_BOOKS,
    wsRotateMs: e.BINANCE_WS_ROTATE_MS,
    intervals: e.MARKETDATA_INTERVALS as CandleInterval[],
    retentionDays: e.MARKETDATA_RETENTION_DAYS,
    bookTradesRetentionDays: e.MARKETDATA_BOOK_TRADES_RETENTION_DAYS ?? e.MARKETDATA_RETENTION_DAYS,
    intradayCandleRetentionDays: e.MARKETDATA_INTRADAY_CANDLE_RETENTION_DAYS,
    tickerSampleMs: e.MARKETDATA_TICKER_SAMPLE_MS,
    bookSampleMs: e.MARKETDATA_BOOK_SAMPLE_MS,
    healthPort: e.HEALTH_PORT,
  };
}
