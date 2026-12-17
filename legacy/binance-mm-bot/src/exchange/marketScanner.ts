import { Decimal } from 'decimal.js';
import type { Exchange } from './Exchange.js';
import type { Ledger } from '../core/ledger.js';
import { logger } from '../logger.js';

const SCAN_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Periodically ranks USDT pairs by volume x spread x volatility for informational logging.
 * Does not influence the trading symbols (those come from config.symbols).
 */
export class MarketScanner {
  private timer: NodeJS.Timeout | null = null;

  constructor(private exchange: Exchange, private ledger: Ledger) {}

  start(): void {
    this.runOnce().catch((err) => logger.error({ component: 'scanner', err }, 'scan failed'));
    this.timer = setInterval(() => {
      this.runOnce().catch((err) => logger.error({ component: 'scanner', err }, 'scan failed'));
    }, SCAN_INTERVAL_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async runOnce(): Promise<void> {
    const tickers = await this.exchange.getTickers24hr();
    const usdtPairs = tickers.filter((t) => t.symbol.endsWith('USDT') && t.bidPrice.gt(0) && t.askPrice.gt(0));

    const scored = usdtPairs.map((t) => {
      const mid = t.bidPrice.plus(t.askPrice).dividedBy(2);
      const spreadPct = mid.gt(0) ? t.askPrice.minus(t.bidPrice).dividedBy(mid) : new Decimal(0);
      const volatility = t.priceChangePercent.abs();
      const score = t.volume.times(spreadPct).times(volatility.plus(1));
      return { ticker: t, spreadPct, volatility, score };
    });

    scored.sort((a, b) => b.score.comparedTo(a.score));

    for (let i = 0; i < Math.min(scored.length, 20); i++) {
      const s = scored[i];
      await this.ledger.recordScannerScore({
        symbol: s.ticker.symbol,
        score: s.score,
        compVolume: s.ticker.volume,
        compSpread: s.spreadPct,
        compVolatility: s.volatility,
        rank: i + 1,
      });
    }

    logger.info({ component: 'scanner', topSymbol: scored[0]?.ticker.symbol }, 'market scan complete');
  }
}
