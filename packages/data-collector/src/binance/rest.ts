import type { Logger } from 'pino';
import type { Candle, CandleInterval, SymbolInfo } from '@algo/contracts';
import { fetchJson } from '../http.js';
import type { TokenBucket } from '../rateLimiter.js';
import { parseExchangeInfo, parseKlineRow, type RawKlineRow } from './parsers.js';

export class BinanceRest {
  constructor(
    private readonly baseUrl: string,
    private readonly limiter: TokenBucket,
    private readonly log: Logger,
  ) {}

  private get<T>(path: string, params: Record<string, string>, weight: number): Promise<T> {
    const qs = new URLSearchParams(params).toString();
    return fetchJson<T>(`${this.baseUrl}${path}${qs ? `?${qs}` : ''}`, {
      limiter: this.limiter,
      weight,
      log: this.log,
      label: `binance ${path}`,
    });
  }

  async exchangeInfo(): Promise<SymbolInfo[]> {
    const body = await this.get<{ symbols: Parameters<typeof parseExchangeInfo>[0]['symbols'] }>('/api/v3/exchangeInfo', {}, 20);
    return parseExchangeInfo(body, Date.now());
  }

  /** Up to 1000 bars per call, weight 2. `endTime` is inclusive. */
  async klines(symbol: string, interval: CandleInterval, opts: { startTime?: number; endTime?: number; limit?: number } = {}): Promise<Candle[]> {
    const params: Record<string, string> = { symbol, interval, limit: String(opts.limit ?? 1000) };
    if (opts.startTime !== undefined) params.startTime = String(opts.startTime);
    if (opts.endTime !== undefined) params.endTime = String(opts.endTime);
    const rows = await this.get<RawKlineRow[]>('/api/v3/klines', params, 2);
    return rows.map((r) => parseKlineRow(symbol, interval, r));
  }
}
