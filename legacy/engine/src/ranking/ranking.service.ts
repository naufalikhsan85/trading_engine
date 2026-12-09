import type { MarketSnapshot, NewRanking, Opportunity, Ranking } from '../db/schema/index.js';
import type { RankingsRepository } from '../db/repositories/rankingsRepository.js';
import {
  computeConfidenceScore,
  computeFinalScore,
  computeOpportunityScore,
  computeSafetyScore,
  type FeatureScores,
} from './scoring.js';

const RETENTION_DAYS = 30;

function toFeatureScores(opportunity: Opportunity): FeatureScores {
  return {
    spreadScore: Number(opportunity.spreadScore),
    liquidityScore: Number(opportunity.liquidityScore),
    volatilityScore: Number(opportunity.volatilityScore),
    momentumScore: Number(opportunity.momentumScore),
    depthScore: Number(opportunity.depthScore),
    fillProbability: Number(opportunity.fillProbability),
  };
}

export class RankingEngineService {
  constructor(
    private readonly repository: RankingsRepository,
    private readonly scannerIntervalMs: number,
  ) {}

  /** T039-T041: compute opportunity/safety/confidence/final scores and persist a ranking row. */
  async evaluate(opportunity: Opportunity, snapshot: MarketSnapshot, now: Date): Promise<Ranking> {
    const features = toFeatureScores(opportunity);

    const opportunityScore = computeOpportunityScore(features);
    const safetyScore = computeSafetyScore(features);
    const confidenceScore = computeConfidenceScore({
      ...features,
      snapshotAgeMs: now.getTime() - snapshot.snapshotTime.getTime(),
      scannerIntervalMs: this.scannerIntervalMs,
    });
    const finalScore = computeFinalScore(opportunityScore, safetyScore, confidenceScore);

    const values: NewRanking = {
      exchange: opportunity.exchange,
      symbol: opportunity.symbol,
      opportunityScore: opportunityScore.toFixed(2),
      safetyScore: safetyScore.toFixed(2),
      confidenceScore: confidenceScore.toFixed(2),
      finalScore: finalScore.toFixed(2),
      rank: 0,
    };

    return this.repository.create(values);
  }

  /** T042: assign rank 1..N (best final_score first) to all rankings created since `since`. */
  async recomputeRanks(since: Date): Promise<void> {
    const recent = await this.repository.listSince(since);
    const sorted = [...recent].sort((a, b) => Number(b.finalScore) - Number(a.finalScore));

    for (let i = 0; i < sorted.length; i++) {
      const row = sorted[i];
      if (!row) continue;
      await this.repository.updateRank(row.id, i + 1);
    }
  }

  async pruneOldRankings(now: Date): Promise<void> {
    const cutoff = new Date(now.getTime() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
    await this.repository.deleteOlderThan(cutoff);
  }
}
