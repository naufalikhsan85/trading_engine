import { Decimal } from 'decimal.js';
import type { OrderStatus } from '../shared/enums/orderStatus.js';
import { MIN_SAFETY_SCORE } from './constants.js';

export interface EntryScores {
  finalScore: number;
  safetyScore: number;
  confidenceScore: number;
}

export interface EntryThresholds {
  minScore: number;
  minConfidence: number;
}

/** TRADING_RULES.md: Final Score >= minScore AND Safety Score >= 60 AND Confidence Score >= minConfidence. */
export function meetsEntryCriteria(scores: EntryScores, thresholds: EntryThresholds): boolean {
  return (
    scores.finalScore >= thresholds.minScore &&
    scores.safetyScore >= MIN_SAFETY_SCORE &&
    scores.confidenceScore >= thresholds.minConfidence
  );
}

/** TRADING_RULES.md capital sizing: >90 -> 70%, 80-90 -> 50%, 70-80 -> 25%, <70 -> no trade. */
export function capitalSizingPct(finalScore: number): number {
  if (finalScore > 90) return 70;
  if (finalScore >= 80) return 50;
  if (finalScore >= 70) return 25;
  return 0;
}

/** An open position is exited once its symbol's opportunity no longer meets the entry score threshold. */
export function shouldExitPosition(finalScore: number, minScore: number): boolean {
  return finalScore < minScore;
}

/**
 * Rounds an order quantity DOWN to the exchange's LOT_SIZE step so the exchange does not
 * reject it. Binance/Indodax require quantity to be an exact multiple of stepSize.
 */
export function roundDownToStep(value: string, step: string): string {
  const stepDecimal = new Decimal(step);
  if (stepDecimal.lte(0)) return new Decimal(value).toFixed();
  return new Decimal(value).div(stepDecimal).floor().mul(stepDecimal).toFixed();
}

/** Rounds an order price to the exchange's PRICE_FILTER tick so the exchange does not reject it. */
export function roundToTick(value: string, tick: string): string {
  const tickDecimal = new Decimal(tick);
  if (tickDecimal.lte(0)) return new Decimal(value).toFixed();
  return new Decimal(value).div(tickDecimal).round().mul(tickDecimal).toFixed();
}

export interface FeatureScoresInput {
  spreadScore: number;
  liquidityScore: number;
  volatilityScore: number;
  momentumScore: number;
  depthScore: number;
  fillProbability: number;
}

const REASON_THRESHOLD = 70;

const FILLED_STATUSES = new Set(['FILLED', 'filled']);
const CANCELLED_STATUSES = new Set(['CANCELED', 'CANCELLED', 'cancelled', 'EXPIRED']);
const REJECTED_STATUSES = new Set(['REJECTED']);

/** T055: maps an exchange-native order status (+ fill progress) onto our OrderStatus enum. */
export function mapExchangeOrderStatus(
  exchangeStatus: string,
  filledQuantity: string,
  totalQuantity: string,
): OrderStatus {
  if (FILLED_STATUSES.has(exchangeStatus)) return 'FILLED';
  if (CANCELLED_STATUSES.has(exchangeStatus)) return 'CANCELLED';
  if (REJECTED_STATUSES.has(exchangeStatus)) return 'REJECTED';
  return new Decimal(filledQuantity).gt(0) && new Decimal(filledQuantity).lt(totalQuantity) ? 'PARTIAL' : 'PLACED';
}

/** Human-readable reasons for the trade journal, derived from the feature scores that drove the entry. */
export function buildEntryReasons(scores: FeatureScoresInput): string[] {
  const reasons: string[] = [];
  if (scores.spreadScore > REASON_THRESHOLD) reasons.push('healthy_spread');
  if (scores.liquidityScore > REASON_THRESHOLD) reasons.push('high_volume');
  if (scores.depthScore > REASON_THRESHOLD) reasons.push('strong_liquidity');
  if (scores.volatilityScore > REASON_THRESHOLD) reasons.push('stable_volatility');
  if (scores.momentumScore > REASON_THRESHOLD) reasons.push('strong_momentum');
  if (scores.fillProbability > REASON_THRESHOLD) reasons.push('high_fill_probability');
  return reasons;
}
