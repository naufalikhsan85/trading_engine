/** T048-T050: percentage change from `previousEquity` to `currentEquity`. */
export function computeReturnPct(currentEquity: number, previousEquity: number): number {
  if (previousEquity === 0) return 0;
  return ((currentEquity - previousEquity) / previousEquity) * 100;
}

/** A stop loss is breached when the return is at or below the negated threshold (e.g. returnPct=-1.5, threshold=1 -> breached). */
export function isStopLossBreached(returnPct: number, thresholdPct: number): boolean {
  return returnPct <= -Math.abs(thresholdPct);
}

/** T051: true if the most recent `threshold` closed positions (most-recent-first) were all losses. */
export function hasConsecutiveLosses(recentRealizedPnl: number[], threshold = 5): boolean {
  if (recentRealizedPnl.length < threshold) return false;
  return recentRealizedPnl.slice(0, threshold).every((pnl) => pnl < 0);
}

/** T047: a single pair's exposure exceeds the configured maximum. */
export function exceedsPairExposure(pairExposurePct: number, maxPairExposurePct: number): boolean {
  return pairExposurePct > maxPairExposurePct;
}

/** T047: total active exposure exceeds the configured maximum. */
export function exceedsActiveExposure(activeExposurePct: number, maxActiveExposurePct: number): boolean {
  return activeExposurePct > maxActiveExposurePct;
}

/** T047: number of open positions has reached or exceeded the configured maximum. */
export function exceedsMaxOpenPositions(openCount: number, maxOpenPositions: number): boolean {
  return openCount >= maxOpenPositions;
}
