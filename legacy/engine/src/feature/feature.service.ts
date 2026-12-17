import { Decimal } from 'decimal.js';
import type { MarketSnapshot, NewOpportunity, Opportunity } from '../db/schema/index.js';
import type { MarketSnapshotsRepository } from '../db/repositories/marketSnapshotsRepository.js';
import type { OpportunitiesRepository } from '../db/repositories/opportunitiesRepository.js';
import { fxRateService } from '../portfolio/fxRate.service.js';
import {
  computeDepthScore,
  computeFillProbability,
  computeLiquidityScore,
  computeMomentumScore,
  computeSpreadScore,
  computeVolatilityScore,
} from './scoring.js';

const RETENTION_DAYS = 30;

export class FeatureEngineService {
  constructor(
    private readonly marketSnapshotsRepository: MarketSnapshotsRepository,
    private readonly opportunitiesRepository: OpportunitiesRepository,
  ) {}

  /** T033-T038: compute feature scores for a snapshot and persist them as an opportunity row. */
  async evaluate(snapshot: MarketSnapshot): Promise<Opportunity> {
    const history = await this.marketSnapshotsRepository.listBySymbol(
      snapshot.exchange,
      snapshot.symbol,
      2,
    );
    const previous = history.find((row) => row.id !== snapshot.id);

    // K1: the 24h ticker volume is in base-asset units (coins), so comparing it directly to a
    // dollar-denominated reference made high-priced majors (BTC) score ~0 "illiquid". Convert it to
    // a USDT quote-volume (base × mid-price, then IDR→USDT for Indodax) so liquidity is comparable.
    const mid = new Decimal(snapshot.bid).add(snapshot.ask).div(2);
    const usdtPerQuote = snapshot.exchange === 'INDODAX'
      ? new Decimal(1).div(await fxRateService.getIdrPerUsdt())
      : new Decimal(1);
    const quoteVolumeUsdt = new Decimal(snapshot.volume24h).mul(mid).mul(usdtPerQuote).toFixed(8);

    const values: NewOpportunity = {
      exchange: snapshot.exchange,
      symbol: snapshot.symbol,
      spreadScore: computeSpreadScore(snapshot.bid, snapshot.ask).toFixed(2),
      liquidityScore: computeLiquidityScore(
        quoteVolumeUsdt,
        snapshot.bidDepth,
        snapshot.askDepth,
      ).toFixed(2),
      volatilityScore: computeVolatilityScore(snapshot.volatility).toFixed(2),
      momentumScore: computeMomentumScore(
        snapshot.bid,
        snapshot.ask,
        previous ? { bid: previous.bid, ask: previous.ask } : undefined,
      ).toFixed(2),
      depthScore: computeDepthScore(snapshot.bidDepth, snapshot.askDepth, snapshot.imbalance).toFixed(
        2,
      ),
      fillProbability: computeFillProbability(
        snapshot.bid,
        snapshot.ask,
        snapshot.bidDepth,
        snapshot.askDepth,
      ).toFixed(2),
    };

    return this.opportunitiesRepository.create(values);
  }

  async pruneOldOpportunities(now: Date): Promise<void> {
    const cutoff = new Date(now.getTime() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
    await this.opportunitiesRepository.deleteOlderThan(cutoff);
  }
}
