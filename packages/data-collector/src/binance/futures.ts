import type { Logger } from 'pino';
import { perpSymbolFor, type FundingRate } from '@algo/contracts';
import { fetchJson } from '../http.js';
import type { TokenBucket } from '../rateLimiter.js';

interface RawFuturesSymbol {
  symbol: string;
  quoteAsset: string;
  contractType: string;
  status: string;
}

interface RawFunding {
  symbol: string;
  fundingTime: number;
  fundingRate: string;
}

/**
 * Public USD-M futures market data (funding history only). No keys, nothing is traded here.
 * `fundingRate` shares a 500 requests / 5 minutes / IP limit, so callers pass a small dedicated limiter.
 */
export class BinanceFutures {
  constructor(
    private readonly baseUrl: string,
    private readonly limiter: TokenBucket,
    private readonly log: Logger,
  ) {}

  private get<T>(path: string, params: Record<string, string>, weight: number): Promise<T> {
    const qs = new URLSearchParams(params).toString();
    return fetchJson<T>(`${this.baseUrl}${path}${qs ? `?${qs}` : ''}`, { limiter: this.limiter, weight, log: this.log, label: `binance-fapi ${path}` });
  }

  /** USDT-margined perpetual symbols that are trading, e.g. `ETHUSDT`, `1000PEPEUSDT`. */
  async perpetuals(): Promise<Set<string>> {
    const body = await this.get<{ symbols: RawFuturesSymbol[] }>('/fapi/v1/exchangeInfo', {}, 1);
    return new Set(body.symbols.filter((s) => s.quoteAsset === 'USDT' && s.contractType === 'PERPETUAL' && s.status === 'TRADING').map((s) => s.symbol));
  }

  /** Up to 1000 funding events from `startTime` (inclusive), oldest first. */
  async fundingRates(symbol: string, startTime: number): Promise<FundingRate[]> {
    const rows = await this.get<RawFunding[]>('/fapi/v1/fundingRate', { symbol, startTime: String(startTime), limit: '1000' }, 1);
    return (Array.isArray(rows) ? rows : [])
      .filter((r) => Number.isFinite(Number(r.fundingRate)) && Number.isFinite(r.fundingTime))
      .map((r) => ({ exchange: 'binance_usdm', symbol, ts: r.fundingTime, rate: String(r.fundingRate) }));
  }
}

/** Perp contract for a spot base (see perpSymbolFor). */
export const perpFor = perpSymbolFor;
