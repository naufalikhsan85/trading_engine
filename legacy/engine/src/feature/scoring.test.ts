import { describe, expect, it } from 'vitest';
import {
  computeDepthScore,
  computeFillProbability,
  computeLiquidityScore,
  computeMomentumScore,
  computeSpreadScore,
  computeVolatilityScore,
} from './scoring.js';

describe('computeSpreadScore (T033)', () => {
  it('returns 100 for zero spread (cheapest to cross)', () => {
    expect(computeSpreadScore('100', '100')).toBe(100);
  });

  it('returns 0 when spread meets/exceeds the healthy threshold (most expensive)', () => {
    // spread = 1% of mid = healthy threshold
    expect(computeSpreadScore('99.5', '100.5')).toBeCloseTo(0, 5);
  });

  it('scales linearly between the threshold and zero spread', () => {
    // spread = 0.5% of mid -> half of threshold -> 50
    expect(computeSpreadScore('99.75', '100.25')).toBeCloseTo(50, 5);
  });
});

describe('computeLiquidityScore (T034)', () => {
  it('returns 0 for no volume and no depth', () => {
    expect(computeLiquidityScore('0', '0', '0')).toBe(0);
  });

  it('returns 100 when volume and depth meet references', () => {
    expect(computeLiquidityScore('10000000', '25', '25')).toBeCloseTo(100, 5);
  });

  it('blends volume (60%) and depth (40%)', () => {
    // volume meets ref (100), depth is 0
    expect(computeLiquidityScore('10000000', '0', '0')).toBeCloseTo(60, 5);
  });
});

describe('computeVolatilityScore (T035)', () => {
  it('peaks near the ideal volatility', () => {
    expect(computeVolatilityScore('0.02')).toBeCloseTo(100, 5);
  });

  it('drops off when volatility is too low', () => {
    const score = computeVolatilityScore('0');
    expect(score).toBeLessThan(100);
    expect(score).toBeGreaterThan(0);
  });

  it('drops off when volatility is extreme', () => {
    expect(computeVolatilityScore('0.2')).toBeLessThan(10);
  });
});

describe('computeMomentumScore (T036)', () => {
  it('returns 50 (neutral) when no previous snapshot exists', () => {
    expect(computeMomentumScore('100', '101')).toBe(50);
  });

  it('returns >50 when price moved up', () => {
    const score = computeMomentumScore('110', '111', { bid: '100', ask: '101' });
    expect(score).toBeGreaterThan(50);
  });

  it('returns <50 when price moved down', () => {
    const score = computeMomentumScore('90', '91', { bid: '100', ask: '101' });
    expect(score).toBeLessThan(50);
  });

  it('saturates at 100/0 for strong moves', () => {
    expect(computeMomentumScore('200', '201', { bid: '100', ask: '101' })).toBeCloseTo(100, 5);
    expect(computeMomentumScore('1', '2', { bid: '100', ask: '101' })).toBeCloseTo(0, 5);
  });
});

describe('computeDepthScore (T037)', () => {
  it('rewards deep, balanced books', () => {
    expect(computeDepthScore('25', '25', '0')).toBeCloseTo(100, 5);
  });

  it('penalizes imbalance', () => {
    const balanced = computeDepthScore('25', '25', '0');
    const imbalanced = computeDepthScore('40', '10', '0.6');
    expect(imbalanced).toBeLessThan(balanced);
  });

  it('returns 50 for an empty but balanced book', () => {
    expect(computeDepthScore('0', '0', '0')).toBeCloseTo(50, 5);
  });
});

describe('computeFillProbability (T038)', () => {
  it('is high for tight spreads and deep books', () => {
    expect(computeFillProbability('99.99', '100.01', '25', '25')).toBeGreaterThan(95);
  });

  it('is lower for wide spreads', () => {
    const tight = computeFillProbability('99.99', '100.01', '25', '25');
    const wide = computeFillProbability('99', '101', '25', '25');
    expect(wide).toBeLessThan(tight);
  });
});
