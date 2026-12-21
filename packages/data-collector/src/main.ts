import { INTERVAL_MS, crossVenuePairs, type SymbolInfo } from '@algo/contracts';
import { parseConfig } from './config.js';
import { createDb } from './db.js';
import { ForexPoller } from './fx.js';
import { Health } from './health.js';
import { createLogger } from './logger.js';
import { TokenBucket } from './rateLimiter.js';
import { purgeOld } from './retention.js';
import { synthMissingDaily } from './synthCandles.js';
import { expandFocus, sameSymbols, selectSymbols } from './universe.js';
import { Writer } from './writer.js';
import { BinanceWsSource } from './binance/wsSource.js';
import { BinanceRest } from './binance/rest.js';
import { BinanceFutures } from './binance/futures.js';
import { sweepRecent } from './binance/backfill.js';
import { IndodaxPollSource } from './indodax/pollSource.js';
import { IndodaxRest } from './indodax/rest.js';
import { loadSeriesBounds, runBackfill, type BackfillJob } from './backfillRunner.js';
import { loadFundingLatest, runWideDaily, wideDailyDue } from './wideDaily.js';
import { runWideBooks } from './wideBooks.js';
import { runWide4h, topIdrByTurnover, wide4hDue } from './wide4h.js';
import { runTrendingOnce } from './trending.js';

const HOUR = 3_600_000;

async function main(): Promise<void> {
  const cfg = parseConfig(process.env);
  const log = createLogger(cfg.logLevel, cfg.pretty);
  if (!cfg.enabled) {
    log.info('MARKETDATA_ENABLED=false, exiting');
    return;
  }

  const { db, pool } = createDb(cfg.databaseUrl);
  const health = new Health();
  const writer = new Writer(db, log, health, { tickerSampleMs: cfg.tickerSampleMs, bookSampleMs: cfg.bookSampleMs });
  writer.start();
  const healthServer = health.serve(cfg.healthPort);

  let stopped = false;
  const timers: NodeJS.Timeout[] = [];
  const stoppers: Array<() => void> = [];

  const useBinance = cfg.exchanges.includes('binance');
  const useIndodax = cfg.exchanges.includes('indodax');

  const binRest = new BinanceRest(
    cfg.binance.restUrl,
    new TokenBucket(cfg.binance.weightBudgetPerMin, cfg.binance.weightBudgetPerMin),
    log,
  );
  const indRest = new IndodaxRest(
    new TokenBucket(Math.max(10, Math.floor(cfg.indodax.reqBudgetPerMin / 3)), cfg.indodax.reqBudgetPerMin),
    log,
  );

  // Both universes are needed up front: focus can be defined by assets listed on both venues.
  let binAll: SymbolInfo[] = [];
  let indAll: SymbolInfo[] = [];
  let binSelected: SymbolInfo[] = [];
  let indSelected: SymbolInfo[] = [];
  let focus = new Set<string>();
  let ws: BinanceWsSource | null = null;
  let poll: IndodaxPollSource | null = null;
  let gapFillTimer: NodeJS.Timeout | null = null;

  const gapFill = () => {
    if (gapFillTimer) return;
    // Debounce: many connections reconnecting at once trigger a single sweep.
    gapFillTimer = setTimeout(() => {
      gapFillTimer = null;
      void sweepRecent(binRest, writer, log, binSelected.map((s) => s.symbol), '1m', 60, () => stopped);
    }, 5_000);
  };

  const startWs = () => {
    ws?.stop();
    ws = new BinanceWsSource(cfg.binance.wsUrl, writer, health, log, gapFill, { rotateAfterMs: cfg.wsRotateMs });
    ws.start(binSelected, focus);
  };

  const startPoll = () => {
    poll?.stop();
    poll = new IndodaxPollSource(indRest, writer, health, log, {
      tickerMs: cfg.indodax.tickerMs,
      depthMs: cfg.indodax.depthMs,
      tradesMs: cfg.indodax.tradesMs,
      intervals: cfg.intervals,
      budgetPerMin: cfg.indodax.reqBudgetPerMin,
    });
    poll.start(indSelected, focus);
  };

  const refresh = async (first: boolean) => {
    let binChanged = false;
    let indChanged = false;
    try {
      if (useBinance) {
        binAll = await binRest.exchangeInfo();
        writer.symbols(binAll);
        const next = selectSymbols(binAll, cfg.binance.symbols, cfg.binance.quotes);
        binChanged = first || !sameSymbols(binSelected, next);
        binSelected = next;
      }
    } catch (err) {
      log.error({ err }, 'binance universe refresh failed');
    }
    try {
      if (useIndodax) {
        indAll = await indRest.pairs();
        writer.symbols(indAll);
        const next = selectSymbols(indAll, cfg.indodax.symbols, cfg.indodax.quotes);
        indChanged = first || !sameSymbols(indSelected, next);
        indSelected = next;
      }
    } catch (err) {
      log.error({ err }, 'indodax universe refresh failed');
    }

    const pairs = crossVenuePairs(binAll, indAll);
    const nextFocus = expandFocus(cfg.focus, cfg.focusOverlap, pairs);
    const focusChanged = nextFocus.size !== focus.size || [...nextFocus].some((s) => !focus.has(s));
    focus = nextFocus;
    log.info(
      { binance: binSelected.length, indodax: indSelected.length, overlap: pairs.length, focus: focus.size },
      'universe set (binance USDT = data, indodax IDR = execution)',
    );

    if (useBinance && (binChanged || focusChanged)) startWs();
    if (useIndodax && (indChanged || focusChanged)) startPoll();
  };

  await refresh(true);
  timers.push(setInterval(() => void refresh(false), HOUR));
  stoppers.push(() => ws?.stop());
  stoppers.push(() => poll?.stop());

  if (useBinance) {
    // Intervals not covered live: initial catch-up, then a sweep each time a bar closes.
    for (const iv of cfg.intervals.filter((i) => i !== '1m')) {
      let running = false;
      const run = async (limit: number) => {
        if (running || stopped) return;
        running = true;
        try {
          await sweepRecent(binRest, writer, log, binSelected.map((s) => s.symbol), iv, limit, () => stopped);
        } finally {
          running = false;
        }
      };
      void run(100);
      timers.push(setInterval(() => void run(3), Math.max(INTERVAL_MS[iv], 300_000)));
    }
    if (cfg.intervals.includes('1m')) void sweepRecent(binRest, writer, log, binSelected.map((s) => s.symbol), '1m', 120, () => stopped);
    timers.push(setInterval(() => gapFill(), 15 * 60_000));
  }

  if (cfg.fx.enabled) {
    const fx = new ForexPoller(writer, health, log, cfg.fx.pollMs);
    fx.start();
    stoppers.push(() => fx.stop());
  }

  if (Object.keys(cfg.backfill).length > 0) {
    const jobs: BackfillJob[] = [];
    if (useBinance) jobs.push({ exchange: 'binance', symbols: binSelected.map((s) => s.symbol), rest: binRest });
    if (useIndodax) jobs.push({ exchange: 'indodax', symbols: indSelected.map((s) => s.symbol), rest: indRest });
    void loadSeriesBounds(db)
      .then((bounds) => runBackfill(jobs, cfg.backfill, bounds, writer, log, () => stopped))
      .then(() => log.info('backfill finished'))
      .catch((err) => log.error({ err }, 'backfill aborted'));
  }

  if (cfg.wideDaily.enabled) {
    // fapi fundingRate shares 500 requests / 5 min / IP: stay far below with 60/min.
    const futures = new BinanceFutures(cfg.binance.fapiUrl, new TokenBucket(10, 60), log);
    let running = false;
    let lastDay: number | null = null;
    const wide = async () => {
      if (running || stopped || indAll.length === 0 || !wideDailyDue(Date.now(), lastDay, cfg.wideDaily.minuteUtc)) return;
      running = true;
      const day = Math.floor(Date.now() / 86_400_000);
      try {
        const [bounds, fundingLatest] = await Promise.all([loadSeriesBounds(db), loadFundingLatest(db)]);
        const r = await runWideDaily(
          { indodax: indRest, binance: binRest, futures, sink: writer, log, shouldStop: () => stopped },
          { indodax: indAll, binance: binAll },
          bounds,
          fundingLatest,
        );
        // Marked done even with per-symbol errors: those series are picked up by tomorrow's incremental pass,
        // and a 403 must not be retried the same day.
        if (!stopped) lastDay = day;
        log.info(r, 'wide daily pass done');
      } catch (err) {
        log.error({ err }, 'wide daily pass failed');
      } finally {
        running = false;
      }
    };
    setTimeout(() => void wide(), 3 * 60_000);
    timers.push(setInterval(() => void wide(), 10 * 60_000));
  }

  if (cfg.wide4h && useIndodax) {
    // Paper-only 4-hour lane: 4h candles of the top IDR pairs, a few minutes after each 4h bar closes.
    let running4 = false;
    let lastSlot: number | null = null;
    const wide4 = async () => {
      if (running4 || stopped || !wide4hDue(Date.now(), lastSlot, 5)) return;
      running4 = true;
      const slot = Math.floor(Date.now() / (4 * HOUR));
      try {
        const [bounds, symbols] = await Promise.all([loadSeriesBounds(db), topIdrByTurnover(db, Date.now())]);
        const r = await runWide4h({ indodax: indRest, sink: writer, log, shouldStop: () => stopped }, symbols, bounds);
        if (!stopped) lastSlot = slot;
        log.info(r, 'wide 4h pass done');
      } catch (err) {
        log.error({ err }, 'wide 4h pass failed');
      } finally {
        running4 = false;
      }
    };
    setTimeout(() => void wide4(), 5 * 60_000);
    timers.push(setInterval(() => void wide4(), 5 * 60_000));
  }

  if (cfg.wideBooks && useIndodax) {
    // One order book every 5 minutes for the top IDR pairs that are not in the focus list (those already get one every 15 s).
    let runningB = false;
    const wideBooks = async () => {
      if (runningB || stopped) return;
      runningB = true;
      try {
        const symbols = (await topIdrByTurnover(db, Date.now())).filter((s) => !focus.has(s));
        const r = await runWideBooks({ indodax: indRest, sink: writer, log, shouldStop: () => stopped }, symbols);
        log.info(r, 'wide books pass done');
      } catch (err) {
        log.error({ err }, 'wide books pass failed');
      } finally {
        runningB = false;
      }
    };
    setTimeout(() => void wideBooks(), 4 * 60_000);
    timers.push(setInterval(() => void wideBooks(), 5 * 60_000));
  }

  if (cfg.trending) {
    // Public "what is trending" snapshot every 6 h (1 h after a refusal); information only.
    let trendingTimer: NodeJS.Timeout | undefined;
    const trendingTick = async () => {
      if (stopped) return;
      const wait = await runTrendingOnce(db, log);
      if (!stopped) trendingTimer = setTimeout(() => void trendingTick(), wait);
    };
    setTimeout(() => void trendingTick(), 90_000);
    stoppers.push(() => clearTimeout(trendingTimer));
  }

  timers.push(
    setInterval(() => {
      void purgeOld(db, log, cfg.retentionDays, Date.now(), cfg.bookTradesRetentionDays, cfg.intradayCandleRetentionDays).catch((err) => log.error({ err }, 'retention failed'));
    }, HOUR),
  );
  if (useIndodax) {
    const syms = indSelected.map((s) => s.symbol);
    const run = () => void synthMissingDaily(db, log, syms).catch((err) => log.error({ err }, 'synth daily failed'));
    timers.push(setInterval(run, 10 * 60_000));
    setTimeout(run, 2 * 60_000);
  }
  timers.push(setInterval(() => log.info(health.snapshot(), 'health'), 60_000));

  const shutdown = async (signal: string) => {
    if (stopped) return;
    stopped = true;
    log.info({ signal }, 'shutting down');
    for (const t of timers) clearInterval(t);
    for (const s of stoppers) s();
    healthServer?.close();
    await writer.stop();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
