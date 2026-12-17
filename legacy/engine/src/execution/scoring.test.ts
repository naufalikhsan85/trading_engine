import { describe, expect, it } from 'vitest';
import { exitBreakevenPct } from './constants.js';
import {
  buildEntryReasons,
  capitalSizingPct,
  mapExchangeOrderStatus,
  meetsEntryCriteria,
  roundDownToStep,
  roundToTick,
  shouldExitPosition,
} from './scoring.js';

describe('execution scoring', () => {
  const thresholds = { minScore: 70, minConfidence: 60 };

  it('T052: meetsEntryCriteria requires final/safety/confidence thresholds per TRADING_RULES.md', () => {
    expect(meetsEntryCriteria({ finalScore: 75, safetyScore: 65, confidenceScore: 65 }, thresholds)).toBe(true);
    expect(meetsEntryCriteria({ finalScore: 69, safetyScore: 65, confidenceScore: 65 }, thresholds)).toBe(false);
    expect(meetsEntryCriteria({ finalScore: 75, safetyScore: 59, confidenceScore: 65 }, thresholds)).toBe(false);
    expect(meetsEntryCriteria({ finalScore: 75, safetyScore: 65, confidenceScore: 59 }, thresholds)).toBe(false);
  });

  it('T052: capitalSizingPct follows the TRADING_RULES.md tiers', () => {
    expect(capitalSizingPct(95)).toBe(70);
    expect(capitalSizingPct(85)).toBe(50);
    expect(capitalSizingPct(75)).toBe(25);
    expect(capitalSizingPct(65)).toBe(0);
  });

  it('T052: shouldExitPosition is true once the final score drops below minScore', () => {
    expect(shouldExitPosition(65, 70)).toBe(true);
    expect(shouldExitPosition(70, 70)).toBe(false);
  });

  it('T054: buildEntryReasons returns reasons for scores above the threshold', () => {
    const reasons = buildEntryReasons({
      spreadScore: 80,
      liquidityScore: 80,
      volatilityScore: 50,
      momentumScore: 50,
      depthScore: 80,
      fillProbability: 50,
    });
    expect(reasons).toEqual(['healthy_spread', 'high_volume', 'strong_liquidity']);
  });

  it('T067: roundDownToStep floors a quantity to the exchange LOT_SIZE step', () => {
    // The exact bug that got BNBUSDT orders rejected: 16.07498437 is not a multiple of 0.001.
    expect(roundDownToStep('16.07498437', '0.00100000')).toBe('16.074');
    expect(roundDownToStep('0.95912345', '0.00001000')).toBe('0.95912');
    expect(roundDownToStep('5', '0')).toBe('5');
  });

  it('T067: roundToTick rounds a price to the exchange PRICE_FILTER tick', () => {
    expect(roundToTick('617.417', '0.01000000')).toBe('617.42');
    expect(roundToTick('617.413', '0.01000000')).toBe('617.41');
    expect(roundToTick('100', '0')).toBe('100');
  });

  it('T055: mapExchangeOrderStatus maps native statuses onto our OrderStatus enum', () => {
    expect(mapExchangeOrderStatus('FILLED', '1', '1')).toBe('FILLED');
    expect(mapExchangeOrderStatus('filled', '1', '1')).toBe('FILLED');
    expect(mapExchangeOrderStatus('CANCELED', '0', '1')).toBe('CANCELLED');
    expect(mapExchangeOrderStatus('REJECTED', '0', '1')).toBe('REJECTED');
    expect(mapExchangeOrderStatus('NEW', '0.5', '1')).toBe('PARTIAL');
    expect(mapExchangeOrderStatus('NEW', '0', '1')).toBe('PLACED');
  });

  it('exitBreakevenPct: round-trip fee+slippage cost used as the score-exit dead-zone', () => {
    // Binance: (0.001 buy + 0.001 sell) fee + (0.002 + 0.002) slippage = 0.006 (0.6%)
    expect(exitBreakevenPct('BINANCE')).toBeCloseTo(0.006, 6);
    // Indodax: (0.002111 buy + 0.004211 sell) fee + (0.002 + 0.002) slippage = 0.010322 (1.0322%)
    expect(exitBreakevenPct('INDODAX')).toBeCloseTo(0.010322, 6);
  });
});
