import type { Exchange } from '../exchange/exchange.interface.js';
import type { ExchangeName } from '../shared/enums/exchange.js';
import type { MarketSnapshotsRepository } from '../db/repositories/marketSnapshotsRepository.js';
import type { FeatureEngineService } from '../feature/feature.service.js';
import type { RankingEngineService } from '../ranking/ranking.service.js';
import { logger } from '../shared/utils/logger.js';
import { buildSnapshot } from './snapshot.js';

const RETENTION_DAYS = 7;

export class ScannerService {
  constructor(
    private readonly exchanges: Exchange[],
    private readonly repository: MarketSnapshotsRepository,
    private readonly symbolsByExchange: Record<ExchangeName, string[]>,
    private readonly featureEngine?: FeatureEngineService,
    private readonly rankingEngine?: RankingEngineService,
  ) {}

  async scanOnce(): Promise<void> {
    const snapshotTime = new Date();

    for (const exchange of this.exchanges) {
      const symbols = this.symbolsByExchange[exchange.name] ?? [];
      for (const symbol of symbols) {
        await this.scanSymbol(exchange, symbol, snapshotTime);
      }
    }

    await this.rankingEngine?.recomputeRanks(snapshotTime);

    const cutoff = new Date(snapshotTime.getTime() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
    await this.repository.deleteOlderThan(cutoff);
    await this.featureEngine?.pruneOldOpportunities(snapshotTime);
    await this.rankingEngine?.pruneOldRankings(snapshotTime);
  }

  private async scanSymbol(exchange: Exchange, symbol: string, snapshotTime: Date): Promise<void> {
    try {
      const [orderBook, ticker] = await Promise.all([
        exchange.getOrderBook(symbol, 10),
        exchange.getTicker(symbol),
      ]);
      const snapshot = buildSnapshot(exchange.name, symbol, orderBook, ticker, snapshotTime);
      const stored = await this.repository.create(snapshot);
      const opportunity = await this.featureEngine?.evaluate(stored);
      if (opportunity) {
        await this.rankingEngine?.evaluate(opportunity, stored, snapshotTime);
      }
    } catch (err) {
      logger.error({ err, exchange: exchange.name, symbol }, 'Scanner failed to fetch snapshot');
    }
  }
}
