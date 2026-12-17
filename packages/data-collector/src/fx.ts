import type { Logger } from 'pino';
import type { FxRate } from '@algo/contracts';
import type { Health } from './health.js';
import type { MarketDataSink } from './sink.js';

export const FRANKFURTER_URL = 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=IDR';
export const ER_API_URL = 'https://open.er-api.com/v6/latest/USD';

export function parseFrankfurter(body: { rates?: { IDR?: number } }): number | null {
  const r = body.rates?.IDR;
  return typeof r === 'number' && r > 0 ? r : null;
}

export function parseErApi(body: { result?: string; rates?: { IDR?: number } }): number | null {
  const r = body.rates?.IDR;
  return body.result === 'success' && typeof r === 'number' && r > 0 ? r : null;
}

/** Mid of bid/ask (the rate you can actually trade at), falling back to the last price. */
export function indodaxUsdtIdrRate(t: { bid: string | null; ask: string | null; last: string }, ts: number): FxRate | null {
  const bid = Number(t.bid);
  const ask = Number(t.ask);
  const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : Number(t.last);
  if (!(mid > 0)) return null;
  return { source: 'indodax:usdt_idr', pair: 'USDT_IDR', ts, rate: String(mid) };
}

type FetchFn = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/**
 * Reference USD/IDR from public forex feeds (both update daily, no key). Frankfurter is the
 * primary; open.er-api is the fallback. A row is written when the rate changes or hourly.
 */
export class ForexPoller {
  private timer: NodeJS.Timeout | null = null;
  private last: { source: string; rate: number; at: number } | null = null;

  constructor(
    private readonly sink: MarketDataSink,
    private readonly health: Health,
    private readonly log: Logger,
    private readonly pollMs: number,
    private readonly fetchFn: FetchFn = fetch as unknown as FetchFn,
  ) {}

  start(): void {
    void this.poll();
    this.timer = setInterval(() => void this.poll(), this.pollMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async poll(now = Date.now()): Promise<FxRate | null> {
    const sources: Array<[string, string, (b: never) => number | null]> = [
      ['forex:frankfurter', FRANKFURTER_URL, parseFrankfurter as (b: never) => number | null],
      ['forex:er-api', ER_API_URL, parseErApi as (b: never) => number | null],
    ];
    for (const [source, url, parse] of sources) {
      try {
        const res = await this.fetchFn(url, { signal: AbortSignal.timeout(15_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rate = parse((await res.json()) as never);
        if (rate === null) throw new Error('no IDR rate in response');
        this.health.touch('forex');
        const unchanged = this.last && this.last.source === source && this.last.rate === rate && now - this.last.at < 3_600_000;
        if (unchanged) return null;
        this.last = { source, rate, at: now };
        const fx: FxRate = { source, pair: 'USD_IDR', ts: now, rate: String(rate) };
        this.sink.fx(fx);
        return fx;
      } catch (err) {
        this.health.error('forex');
        this.log.warn({ err, source }, 'forex source failed');
      }
    }
    return null;
  }
}
