import { Decimal } from 'decimal.js';
import type { MarketSnapshot, RankedOpportunity } from '../types.js';
import { PositionManagerPool } from './positionManager.js';
import { TieredRiskManager } from './tieredRiskManager.js';
import { opportunityKey } from './rankingEngine.js';
import { config } from '../config.js';
import { logger } from '../logger.js';

/**
 * Allocates active capital across the top-N ranked opportunities
 * (AOH_IMPLEMENTATION_PLAN.md §4.7). Opens new positions for high-scoring pairs
 * not yet held, and requests an exit for FILLED positions that fell out of the
 * top-N or below EXIT_SCORE_THRESHOLD.
 */
export class CapitalAllocator {
  constructor(private risk: TieredRiskManager, private positions: PositionManagerPool) {}

  async allocate(ranked: RankedOpportunity[], snapshots: Map<string, MarketSnapshot>): Promise<void> {
    const eligible = ranked.filter((r) => r.finalScore.gte(config.minFinalScoreToTrade));
    const top = eligible.slice(0, config.topNOpportunities);
    const topKeys = new Set(top.map((r) => opportunityKey(r.exchange, r.symbol)));

    const totalEquity = await this.risk.getTotalEquityQuote();
    const activeCapital = totalEquity.times(config.activeCapitalPct);

    for (let i = 0; i < top.length; i++) {
      const r = top[i];
      if (this.positions.has(r.exchange, r.symbol)) continue;

      const weight = new Decimal(config.allocationWeights[i] ?? 0);
      if (weight.lte(0)) continue;

      const targetNotional = Decimal.max(
        config.minTradeNotional,
        Decimal.min(config.maxTradeNotional, activeCapital.times(weight)),
      );

      const ok = await this.risk.canOpenPosition(r.symbol, targetNotional);
      if (!ok) continue;

      const key = opportunityKey(r.exchange, r.symbol);
      const snapshot = snapshots.get(key);
      if (!snapshot) {
        logger.warn({ component: 'capitalAllocator', key }, 'no snapshot for top opportunity, skipping');
        continue;
      }

      await this.positions.openPosition(r, targetNotional, snapshot.bid);
    }

    const rankedByKey = new Map(ranked.map((r) => [opportunityKey(r.exchange, r.symbol), r]));
    for (const pm of this.positions.getAll()) {
      if (pm.position.status !== 'FILLED') continue;

      const key = opportunityKey(pm.exchange, pm.symbol);
      const current = rankedByKey.get(key);
      const droppedOut = !topKeys.has(key);
      const scoreLow = current ? current.finalScore.lt(config.exitScoreThreshold) : true;

      if (droppedOut || scoreLow) {
        await this.positions.requestExit(pm.exchange, pm.symbol, 'score_dropped');
      }
    }
  }
}
