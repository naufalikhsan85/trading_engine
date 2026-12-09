import { Decimal } from 'decimal.js';
import type { Opportunity, RankedOpportunity, SafetyScore } from '../types.js';

/** Builds the lookup key shared by OpportunityEngine/SafetyEngine/RankingEngine outputs. */
export function opportunityKey(exchange: string, symbol: string): string {
  return `${exchange}:${symbol}`;
}

export class RankingEngine {
  /** finalScore = opportunityScore * safetyScore.score, sorted descending. */
  rank(opportunities: Opportunity[], safetyScores: Map<string, SafetyScore>): RankedOpportunity[] {
    const ranked = opportunities.map((o) => {
      const safety = safetyScores.get(opportunityKey(o.exchange, o.symbol));
      const safetyScore = safety?.score ?? new Decimal(0);
      return {
        exchange: o.exchange,
        symbol: o.symbol,
        opportunityScore: o.opportunityScore,
        safetyScore,
        finalScore: o.opportunityScore.times(safetyScore),
      };
    });

    ranked.sort((a, b) => b.finalScore.comparedTo(a.finalScore));
    return ranked;
  }
}
