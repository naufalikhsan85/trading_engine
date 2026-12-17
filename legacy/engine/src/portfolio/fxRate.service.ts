import { config } from '../config/config.js';
import { logger } from '../shared/utils/logger.js';

/** Indodax public ticker for the USDT/IDR market — a realtime, crypto-native USDT→IDR rate. */
const INDODAX_USDT_IDR_URL = 'https://indodax.com/api/ticker/usdt_idr';

interface IndodaxTickerResponse {
  ticker?: { last?: string };
}

/**
 * Provides a realtime IDR-per-USDT exchange rate fetched from the internet, cached briefly, with a
 * fallback to the configured static rate when the network source is unavailable. The USDT/IDR market
 * rate is used rather than Bank Indonesia's USD/IDR because the bot settles in USDT, not USD.
 */
export class FxRateService {
  private cached?: { rate: number; at: number };

  constructor(
    private readonly fallbackRate: number = config.PORTFOLIO_IDR_PER_USDT,
    private readonly ttlMs: number = 5 * 60_000,
  ) {}

  async getIdrPerUsdt(): Promise<number> {
    if (this.cached && Date.now() - this.cached.at < this.ttlMs) return this.cached.rate;

    try {
      const response = await fetch(INDODAX_USDT_IDR_URL);
      if (response.ok) {
        const json = (await response.json()) as IndodaxTickerResponse;
        const rate = Number(json.ticker?.last);
        if (Number.isFinite(rate) && rate > 0) {
          this.cached = { rate, at: Date.now() };
          return rate;
        }
      }
      logger.warn({ status: response.status }, 'FX rate fetch returned no usable rate, using fallback');
    } catch (err) {
      logger.error({ err }, 'FX rate fetch failed, using fallback');
    }

    return this.cached?.rate ?? this.fallbackRate;
  }
}

/** Shared instance so all converters benefit from a single cached realtime rate. */
export const fxRateService = new FxRateService();
