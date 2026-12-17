function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export interface FeatureScores {
  spreadScore: number;
  liquidityScore: number;
  volatilityScore: number;
  momentumScore: number;
  depthScore: number;
  fillProbability: number;
}

/** Opportunity Score (T039): weighted blend of the Phase 6 feature scores. Range 0-100. */
export function computeOpportunityScore(scores: FeatureScores): number {
  const value =
    scores.spreadScore * 0.25 +
    scores.liquidityScore * 0.2 +
    scores.volatilityScore * 0.2 +
    scores.momentumScore * 0.15 +
    scores.depthScore * 0.1 +
    scores.fillProbability * 0.1;

  return clamp(value, 0, 100);
}

/**
 * Safety Score (T040): rewards liquidity, depth and a healthy market while penalizing
 * pump risk (extreme momentum), thin liquidity and extreme volatility. Range 0-100.
 */
export function computeSafetyScore(scores: FeatureScores): number {
  const positives = (scores.liquidityScore + scores.depthScore + scores.volatilityScore) / 3;

  const pumpRisk = Math.abs(scores.momentumScore - 50) * 2;
  const thinLiquidity = 100 - scores.liquidityScore;
  const extremeVolatility = 100 - scores.volatilityScore;
  const negatives = (pumpRisk + thinLiquidity + extremeVolatility) / 3;

  return clamp(positives - negatives * 0.5, 0, 100);
}

export interface ConfidenceInputs extends FeatureScores {
  /** Age of the underlying market snapshot, in milliseconds. */
  snapshotAgeMs: number;
  /** Expected scanner interval, in milliseconds (used to judge data freshness). */
  scannerIntervalMs: number;
}

/**
 * Confidence Score (T041): combines data freshness, market stability (volatility score)
 * and agreement between the underlying feature signals. Range 0-100.
 */
export function computeConfidenceScore(inputs: ConfidenceInputs): number {
  const freshness = clamp(
    100 - ((inputs.snapshotAgeMs - inputs.scannerIntervalMs) / inputs.scannerIntervalMs) * 50,
    0,
    100,
  );

  const stability = inputs.volatilityScore;

  const signals = [
    inputs.spreadScore,
    inputs.liquidityScore,
    inputs.volatilityScore,
    inputs.momentumScore,
    inputs.depthScore,
    inputs.fillProbability,
  ];
  const mean = signals.reduce((sum, v) => sum + v, 0) / signals.length;
  const variance = signals.reduce((sum, v) => sum + (v - mean) ** 2, 0) / signals.length;
  const stdDev = Math.sqrt(variance);
  const agreement = clamp(100 - stdDev, 0, 100);

  return clamp(freshness * 0.4 + stability * 0.3 + agreement * 0.3, 0, 100);
}

/** Final Score: blends opportunity, safety and confidence scores. Range 0-100. */
export function computeFinalScore(
  opportunityScore: number,
  safetyScore: number,
  confidenceScore: number,
): number {
  return clamp(opportunityScore * 0.5 + safetyScore * 0.3 + confidenceScore * 0.2, 0, 100);
}
