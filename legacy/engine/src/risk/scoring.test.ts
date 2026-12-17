import { describe, expect, it } from 'vitest';
import {
  computeReturnPct,
  exceedsActiveExposure,
  exceedsMaxOpenPositions,
  exceedsPairExposure,
  hasConsecutiveLosses,
  isStopLossBreached,
} from './scoring.js';

describe('risk scoring', () => {
  it('computeReturnPct: computes percentage change', () => {
    expect(computeReturnPct(110, 100)).toBeCloseTo(10, 6);
    expect(computeReturnPct(95, 100)).toBeCloseTo(-5, 6);
    expect(computeReturnPct(100, 0)).toBe(0);
  });

  it('isStopLossBreached: breached when return is at or below the negated threshold', () => {
    expect(isStopLossBreached(-1.5, 1)).toBe(true);
    expect(isStopLossBreached(-1, 1)).toBe(true);
    expect(isStopLossBreached(-0.5, 1)).toBe(false);
    expect(isStopLossBreached(1, 1)).toBe(false);
  });

  it('hasConsecutiveLosses: true only when all of the threshold most-recent trades lost', () => {
    expect(hasConsecutiveLosses([-1, -2, -3, -4, -5], 5)).toBe(true);
    expect(hasConsecutiveLosses([-1, -2, -3, -4, 1], 5)).toBe(false);
    expect(hasConsecutiveLosses([-1, -2, -3, -4], 5)).toBe(false);
  });

  it('exceedsPairExposure / exceedsActiveExposure / exceedsMaxOpenPositions', () => {
    expect(exceedsPairExposure(25, 20)).toBe(true);
    expect(exceedsPairExposure(15, 20)).toBe(false);
    expect(exceedsActiveExposure(60, 50)).toBe(true);
    expect(exceedsActiveExposure(40, 50)).toBe(false);
    expect(exceedsMaxOpenPositions(3, 3)).toBe(true);
    expect(exceedsMaxOpenPositions(2, 3)).toBe(false);
  });
});
