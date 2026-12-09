import type { Logger } from 'pino';
import { INTERVAL_MS, type CandleInterval, type SymbolInfo } from '@algo/contracts';
import { buildBookSnapshot } from '../bookStats.js';
import type { Health } from '../health.js';
import type { MarketDataSink } from '../sink.js';
import { indodaxUsdtIdrRate } from '../fx.js';
import { EndpointBlockedError } from '../http.js';
import { INDODAX_TF, parseTickerAll } from './parsers.js';
import type { IndodaxRest } from './rest.js';

export interface PollConfig {
  tickerMs: number;
  depthMs: number;
  tradesMs: number;
  intervals: CandleInterval[];
  budgetPerMin: number;
}

interface Job {
  key: string;
  intervalMs: number;
  nextAt: number;
  run: () => Promise<void>;
}

/**
 * Polling scheduler. Every request goes through the shared limiter inside `IndodaxRest`,
 * so when the budget is tight jobs simply run late instead of exceeding 180 requests/min.
 * Jobs run one at a time, earliest-due first.
 */
export class IndodaxPollSource {
  private stopped = false;
  private jobs: Job[] = [];
  private lastTid = new Map<string, number>();

  constructor(
    private readonly rest: IndodaxRest,
    private readonly sink: MarketDataSink,
    private readonly health: Health,
    private readonly log: Logger,
    private readonly cfg: PollConfig,
  ) {}

  start(symbols: SymbolInfo[], focus: Set<string>): void {
    const now = Date.now();
    const bySymbol = new Map(symbols.map((s) => [s.symbol, s]));
    const intervals = this.cfg.intervals.filter((i) => INDODAX_TF[i]);
    const focusSyms = symbols.filter((s) => focus.has(s.symbol)).map((s) => s.symbol);
    const otherSyms = symbols.filter((s) => !focus.has(s.symbol)).map((s) => s.symbol);

    this.jobs.push({
      key: 'ticker_all',
      intervalMs: this.cfg.tickerMs,
      nextAt: now,
      run: async () => {
        const tickers = parseTickerAll(await this.rest.tickerAll(), bySymbol, Date.now());
        for (const t of tickers) {
          this.sink.ticker(t);
          if (t.symbol === 'usdt_idr') {
            const fx = indodaxUsdtIdrRate(t, t.ts);
            if (fx) this.sink.fx(fx);
          }
        }
      },
    });

    focusSyms.forEach((sym, i) => {
      this.jobs.push({
        key: `depth:${sym}`,
        intervalMs: this.cfg.depthMs,
        nextAt: now + (i * this.cfg.depthMs) / Math.max(1, focusSyms.length),
        run: async () => {
          const { bids, asks } = await this.rest.depth(sym);
          this.sink.book(buildBookSnapshot('indodax', sym, Date.now(), bids, asks));
        },
      });
      this.jobs.push({
        key: `trades:${sym}`,
        intervalMs: this.cfg.tradesMs,
        nextAt: now + (i * this.cfg.tradesMs) / Math.max(1, focusSyms.length),
        run: async () => {
          const last = this.lastTid.get(sym) ?? 0;
          let max = last;
          for (const t of await this.rest.trades(sym)) {
            const id = Number(t.tradeId);
            if (id <= last) continue;
            max = Math.max(max, id);
            this.sink.trade(t);
          }
          this.lastTid.set(sym, max);
        },
      });
      for (const iv of intervals) this.pushCandleJob(sym, iv, i, focusSyms.length, now, 5);
    });

    // Pairs outside the focus list only get slow candles; their live price comes from ticker_all.
    const slow = intervals.filter((iv) => INTERVAL_MS[iv] >= INTERVAL_MS['1h']);
    otherSyms.forEach((sym, i) => {
      for (const iv of slow) this.pushCandleJob(sym, iv, i, otherSyms.length, now, 3);
    });

    const demandPerMin = Math.round(this.jobs.reduce((s, j) => s + 60_000 / j.intervalMs, 0));
    const info = { jobs: this.jobs.length, focus: focusSyms.length, others: otherSyms.length, demandPerMin, budgetPerMin: this.cfg.budgetPerMin };
    if (demandPerMin > this.cfg.budgetPerMin) {
      this.log.warn(info, 'indodax polling demand exceeds the request budget; jobs will run late. Shrink the focus list or lengthen the intervals');
    } else {
      this.log.info(info, 'starting indodax polling');
    }
    void this.loop();
  }

  private pushCandleJob(sym: string, iv: CandleInterval, idx: number, count: number, now: number, bars: number): void {
    const period = Math.max(INTERVAL_MS[iv], 60_000);
    this.jobs.push({
      key: `candles:${sym}:${iv}`,
      intervalMs: period,
      nextAt: now + (idx * period) / Math.max(1, count),
      run: async () => {
        const end = Date.now();
        const rows = await this.rest.history(sym, iv, end - bars * INTERVAL_MS[iv], end);
        for (const c of rows) if (c.openTime + INTERVAL_MS[iv] <= end) this.sink.candle(c);
      },
    });
  }

  stop(): void {
    this.stopped = true;
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      let next = this.jobs[0];
      for (const j of this.jobs) if (!next || j.nextAt < next.nextAt) next = j;
      if (!next) return;

      const wait = next.nextAt - Date.now();
      if (wait > 0) {
        await new Promise((r) => setTimeout(r, Math.min(wait, 1000)));
        continue;
      }
      try {
        await next.run();
        this.health.touch('indodax:poll');
      } catch (err) {
        if (err instanceof EndpointBlockedError) {
          this.log.debug({ job: next.key }, 'skipped, endpoint paused');
        } else {
          this.health.error('indodax:poll');
          this.log.warn({ err, job: next.key }, 'indodax job failed');
        }
      }
      next.nextAt = Date.now() + next.intervalMs;
    }
  }
}
