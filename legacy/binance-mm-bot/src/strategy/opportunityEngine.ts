import { Decimal } from 'decimal.js';
import type { MarketSnapshot, Opportunity, OpportunityScoreComponents } from '../types.js';
import { config } from '../config.js';

const clamp = (v: Decimal, min: Decimal, max: Decimal): Decimal => Decimal.max(min, Decimal.min(max, v));

/**
 * V1 scoring formula (AOH_IMPLEMENTATION_PLAN.md §4.4) — constants in config.ts
 * are reasonable defaults that need calibration against real data.
 */
export class OpportunityEngine {
  computeOpportunity(
    snapshot: MarketSnapshot,
    inventoryQuoteForSymbol: Decimal,
    maxExposurePerPairQuote: Decimal,
  ): Opportunity {
    const targetSpread = new Decimal(config.targetSpreadPct);
    const spreadScore = targetSpread.gt(0) ? snapshot.spreadPct.dividedBy(targetSpread) : new Decimal(0);

    const targetVolatility = new Decimal(config.targetVolatility);
    const volatilityScore = targetVolatility.gt(0)
      ? clamp(snapshot.volatility.dividedBy(targetVolatility), new Decimal(0), new Decimal(2))
      : new Decimal(0);

    const volumeNormRef = new Decimal(config.volumeNormRefUsdt);
    const volumeScore =
      snapshot.volume24h.gt(0) && volumeNormRef.gt(1)
        ? Decimal.log10(snapshot.volume24h).dividedBy(Decimal.log10(volumeNormRef))
        : new Decimal(0);

    const minDepth = new Decimal(config.minDepthQuote);
    const liquidityScore = minDepth.gt(0)
      ? Decimal.min(snapshot.depthBidQuote, snapshot.depthAskQuote).dividedBy(minDepth)
      : new Decimal(0);

    const fillProbability = clamp(spreadScore.times(liquidityScore), new Decimal(0), new Decimal(1));

    const feePenalty = snapshot.spreadPct.gt(0)
      ? new Decimal(config.roundtripFeePct).dividedBy(snapshot.spreadPct)
      : new Decimal(0);

    const inventoryPenalty = maxExposurePerPairQuote.gt(0)
      ? inventoryQuoteForSymbol.dividedBy(maxExposurePerPairQuote)
      : new Decimal(0);

    const opportunityScore = spreadScore
      .plus(volatilityScore)
      .plus(volumeScore)
      .plus(liquidityScore)
      .plus(fillProbability)
      .minus(feePenalty)
      .minus(inventoryPenalty);

    const components: OpportunityScoreComponents = {
      spreadScore,
      volatilityScore,
      volumeScore,
      liquidityScore,
      fillProbability,
      feePenalty,
      inventoryPenalty,
    };

    return {
      exchange: snapshot.exchange,
      symbol: snapshot.symbol,
      opportunityScore,
      components,
    };
  }
}
