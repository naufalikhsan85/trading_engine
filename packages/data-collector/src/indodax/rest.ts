import type { Logger } from 'pino';
import { indodaxRestId, type Candle, type CandleInterval, type SymbolInfo, type Trade } from '@algo/contracts';
import { fetchJson } from '../http.js';
import type { TokenBucket } from '../rateLimiter.js';
import {
  INDODAX_TF,
  parseDepth,
  parseHistory,
  parsePairs,
  parseTrades,
  type RawHistoryRow,
  type RawPair,
  type RawTicker,
  type RawTrade,
} from './parsers.js';

const BASE_URL = 'https://indodax.com';

export class IndodaxRest {
  constructor(
    private readonly limiter: TokenBucket,
    private readonly log: Logger,
    private readonly baseUrl: string = BASE_URL,
  ) {}

  private get<T>(path: string): Promise<T> {
    return fetchJson<T>(`${this.baseUrl}${path}`, {
      limiter: this.limiter,
      weight: 1,
      log: this.log,
      label: `indodax ${path.split('?')[0]}`,
    });
  }

  async pairs(): Promise<SymbolInfo[]> {
    const [pairs, inc] = await Promise.all([
      this.get<RawPair[]>('/api/pairs'),
      this.get<{ increments?: Record<string, string> }>('/api/price_increments'),
    ]);
    return parsePairs(pairs, inc.increments ?? {}, Date.now());
  }

  async tickerAll(): Promise<Record<string, RawTicker>> {
    const body = await this.get<{ tickers: Record<string, RawTicker> }>('/api/ticker_all');
    return body.tickers;
  }

  async depth(tickerId: string) {
    return parseDepth(await this.get(`/api/depth/${indodaxRestId(tickerId)}`));
  }

  async trades(tickerId: string): Promise<Trade[]> {
    return parseTrades(tickerId, await this.get<RawTrade[]>(`/api/trades/${indodaxRestId(tickerId)}`));
  }

  /** `from`/`to` are epoch ms here; the API wants seconds. Returns [] for unsupported intervals. */
  async history(tickerId: string, interval: CandleInterval, fromMs: number, toMs: number): Promise<Candle[]> {
    const tf = INDODAX_TF[interval];
    if (!tf) return [];
    const qs = new URLSearchParams({
      from: String(Math.floor(fromMs / 1000)),
      to: String(Math.floor(toMs / 1000)),
      tf,
      symbol: indodaxRestId(tickerId).toUpperCase(),
    });
    const rows = await this.get<RawHistoryRow[]>(`/tradingview/history_v2?${qs.toString()}`);
    return parseHistory(tickerId, interval, Array.isArray(rows) ? rows : []);
  }
}
