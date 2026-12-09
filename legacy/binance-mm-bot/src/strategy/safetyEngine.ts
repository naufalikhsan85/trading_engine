import { Decimal } from 'decimal.js';
import type { MarketSnapshot, SafetyScore, SafetyScoreComponents } from '../types.js';
import { config } from '../config.js';

const ZERO = new Decimal(0);
const ONE = new Decimal(1);
const clamp01 = (v: Decimal): Decimal => Decimal.max(ZERO, Decimal.min(ONE, v));

/** 1 - coefficient of variation, clamped to [0,1]. Defaults to 1 (stable) with <2 samples. */
function stability(values: Decimal[]): Decimal {
  if (values.length < 2) return ONE;
  const mean = values.reduce((acc, v) => acc.plus(v), ZERO).dividedBy(values.length);
  if (mean.lte(0)) return ONE;
  const variance = values.reduce((acc, v) => acc.plus(v.minus(mean).pow(2)), ZERO).dividedBy(values.length);
  const stddev = Decimal.sqrt(variance);
  return clamp01(ONE.minus(stddev.dividedBy(mean)));
}

/**
 * V1 scoring formula (AOH_IMPLEMENTATION_PLAN.md §4.5) — constants in config.ts
 * are reasonable defaults that need calibration against real data.
 */
export class SafetyEngine {
  computeSafety(snapshot: MarketSnapshot, history: MarketSnapshot[]): SafetyScore {
    const minDepth = new Decimal(config.minDepthQuote);
    const liquidity = minDepth.gt(0)
      ? clamp01(Decimal.min(snapshot.depthBidQuote, snapshot.depthAskQuote).dividedBy(minDepth))
      : ZERO;

    const depthStability = stability(history.map((h) => Decimal.min(h.depthBidQuote, h.depthAskQuote)));
    const volumeStability = stability(history.map((h) => h.volume24h));

    const spreadAnomalyPenalty = snapshot.spreadPct.gt(config.spreadAnomalyPct) ? ONE : ZERO;
    const volatilityPenalty = snapshot.volatility.gt(config.maxSafeVolatility) ? ONE : ZERO;
    const pumpRiskPenalty = snapshot.priceChangePercent24h.dividedBy(100).abs().gt(config.pumpThresholdPct) ? ONE : ZERO;

    const components: SafetyScoreComponents = {
      liquidity,
      depthStability,
      volumeStability,
      spreadAnomalyPenalty,
      volatilityPenalty,
      pumpRiskPenalty,
    };

    const score = clamp01(
      liquidity
        .plus(depthStability)
        .plus(volumeStability)
        .minus(spreadAnomalyPenalty)
        .minus(volatilityPenalty)
        .minus(pumpRiskPenalty),
    );

    return {
      exchange: snapshot.exchange,
      symbol: snapshot.symbol,
      score,
      components,
    };
  }
}
