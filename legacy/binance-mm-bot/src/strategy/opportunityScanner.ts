import { Decimal } from 'decimal.js';
import type { Exchange } from '../exchange/Exchange.js';
import type { Ledger } from '../core/ledger.js';
import type { MarketSnapshot, Ticker24hr } from '../types.js';
import { config } from '../config.js';
import { logger } from '../logger.js';

interface MidPoint {
  ts: number;
  mid: Decimal;
}

export interface OpportunityScannerOptions {
  exchangeName: string;
  /** Quote-currency suffixes that define this exchange's universe, e.g. ['USDT'] or ['IDR']. */
  quoteCurrencies: string[];
  /** Symbols always included regardless of the volume filter (e.g. 'usdtidr' for FX conversion). */
  alwaysInclude?: string[];
}

/**
 * Multi-exchange replacement for marketScanner.ts. Builds MarketSnapshot[] per
 * scan cycle (depth, rolling volatility) and persists them to market_snapshots
 * for OpportunityEngine/SafetyEngine to consume.
 */
export class OpportunityScanner {
  private timer: NodeJS.Timeout | null = null;
  private midHistory = new Map<string, MidPoint[]>();

  constructor(private exchange: Exchange, private ledger: Ledger, private opts: OpportunityScannerOptions) {}

  start(): void {
    this.runOnce().catch((err) => logger.error({ component: 'opportunityScanner', exchange: this.opts.exchangeName, err }, 'scan failed'));
    this.timer = setInterval(() => {
      this.runOnce().catch((err) => logger.error({ component: 'opportunityScanner', exchange: this.opts.exchangeName, err }, 'scan failed'));
    }, config.opportunityScanIntervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<MarketSnapshot[]> {
    const tickers = await this.exchange.getTickers24hr();
    const universe = this.selectUniverse(tickers);
    const now = Date.now();
    const snapshots: MarketSnapshot[] = [];

    for (const t of universe) {
      const mid = t.bidPrice.plus(t.askPrice).dividedBy(2);
      const spreadPct = mid.gt(0) ? t.askPrice.minus(t.bidPrice).dividedBy(mid) : new Decimal(0);

      this.recordMid(t.symbol, now, mid);
      const volatility = this.computeVolatility(t.symbol);

      let depthBidQuote = new Decimal(0);
      let depthAskQuote = new Decimal(0);
      try {
        const depth = await this.exchange.getOrderbookDepth(t.symbol, 50);
        const lowerBound = mid.times(1 - config.depthRangePct);
        const upperBound = mid.times(1 + config.depthRangePct);
        depthBidQuote = depth.bids
          .filter((l) => l.price.gte(lowerBound))
          .reduce((acc, l) => acc.plus(l.price.times(l.qty)), new Decimal(0));
        depthAskQuote = depth.asks
          .filter((l) => l.price.lte(upperBound))
          .reduce((acc, l) => acc.plus(l.price.times(l.qty)), new Decimal(0));
      } catch (err) {
        logger.warn({ component: 'opportunityScanner', exchange: this.opts.exchangeName, symbol: t.symbol, err }, 'depth fetch failed');
      }

      const snapshot: MarketSnapshot = {
        exchange: this.opts.exchangeName,
        symbol: t.symbol,
        bid: t.bidPrice,
        ask: t.askPrice,
        mid,
        spreadPct,
        volume24h: t.volume,
        tradeCount24h: t.tradeCount,
        volatility,
        depthBidQuote,
        depthAskQuote,
        priceChangePercent24h: t.priceChangePercent,
        ts: now,
      };
      snapshots.push(snapshot);

      await this.ledger.recordMarketSnapshot({
        exchange: snapshot.exchange,
        symbol: snapshot.symbol,
        bestBid: snapshot.bid,
        bestAsk: snapshot.ask,
        vol24h: snapshot.volume24h,
        tradeCount24h: snapshot.tradeCount24h,
        volatility: snapshot.volatility,
        depthBidQuote: snapshot.depthBidQuote,
        depthAskQuote: snapshot.depthAskQuote,
      });
    }

    logger.info(
      { component: 'opportunityScanner', exchange: this.opts.exchangeName, universeSize: snapshots.length },
      'scan complete',
    );
    return snapshots;
  }

  private selectUniverse(tickers: Ticker24hr[]): Ticker24hr[] {
    const { quoteCurrencies, alwaysInclude = [] } = this.opts;
    const alwaysSet = new Set(alwaysInclude.map((s) => s.toLowerCase()));
    const minVolume = this.minUniverseVolumeQuote();

    return tickers.filter((t) => {
      if (t.bidPrice.lte(0) || t.askPrice.lte(0)) return false;
      if (alwaysSet.has(t.symbol.toLowerCase())) return true;

      const matchesQuote = quoteCurrencies.some((q) => t.symbol.toUpperCase().endsWith(q.toUpperCase()));
      if (!matchesQuote) return false;

      const mid = t.bidPrice.plus(t.askPrice).dividedBy(2);
      return this.quoteVolume(t, mid).gte(minVolume);
    });
  }

  /** Approximate 24h volume denominated in this exchange's quote currency. */
  private quoteVolume(t: Ticker24hr, mid: Decimal): Decimal {
    if (this.opts.exchangeName === 'indodax') return t.volume; // already quote-currency (IDR)
    return t.volume.times(mid); // Binance: base-asset volume * price ~= quote volume
  }

  private minUniverseVolumeQuote(): Decimal {
    return this.opts.exchangeName === 'indodax'
      ? new Decimal(config.minUniverseVolumeIdr)
      : new Decimal(config.minUniverseVolumeUsdt);
  }

  private recordMid(symbol: string, ts: number, mid: Decimal): void {
    const hist = this.midHistory.get(symbol) ?? [];
    hist.push({ ts, mid });
    const cutoff = ts - config.volatilityWindowMs;
    while (hist.length > 0 && hist[0].ts < cutoff) hist.shift();
    this.midHistory.set(symbol, hist);
  }

  /** Std. deviation of mid-price returns over the rolling volatility window. */
  private computeVolatility(symbol: string): Decimal {
    const hist = this.midHistory.get(symbol) ?? [];
    if (hist.length < 3) return new Decimal(0);

    const returns: Decimal[] = [];
    for (let i = 1; i < hist.length; i++) {
      const prev = hist[i - 1].mid;
      if (prev.isZero()) continue;
      returns.push(hist[i].mid.minus(prev).dividedBy(prev));
    }
    if (returns.length === 0) return new Decimal(0);

    const mean = returns.reduce((acc, r) => acc.plus(r), new Decimal(0)).dividedBy(returns.length);
    const variance = returns.reduce((acc, r) => acc.plus(r.minus(mean).pow(2)), new Decimal(0)).dividedBy(returns.length);
    return Decimal.sqrt(variance);
  }
}
