import { describe, expect, it } from 'vitest';
import {
  computeConfidenceScore,
  computeFinalScore,
  computeOpportunityScore,
  computeSafetyScore,
  type FeatureScores,
} from './scoring.js';

const perfect: FeatureScores = {
  spreadScore: 100,
  liquidityScore: 100,
  volatilityScore: 100,
  momentumScore: 50,
  depthScore: 100,
  fillProbability: 100,
};

const poor: FeatureScores = {
  spreadScore: 0,
  liquidityScore: 0,
  volatilityScore: 0,
  momentumScore: 100,
  depthScore: 0,
  fillProbability: 0,
};

describe('computeOpportunityScore (T039)', () => {
  it('weights feature scores per the TRADING_RULES formula', () => {
    // 100*(.25+.2+.2+.1+.1) + 50*.15 = 85 + 7.5
    expect(computeOpportunityScore(perfect)).toBeCloseTo(92.5, 5);
  });

  it('returns a low score for the worst inputs', () => {
    // only momentum (extreme, weight .15) is non-zero: 100*.15
    expect(computeOpportunityScore(poor)).toBeCloseTo(15, 5);
  });
});

describe('computeSafetyScore (T040)', () => {
  it('is high for liquid, balanced, stable markets', () => {
    expect(computeSafetyScore(perfect)).toBeGreaterThan(90);
  });

  it('is low for thin, extreme, pumping markets', () => {
    expect(computeSafetyScore(poor)).toBeLessThan(20);
  });
});

describe('computeConfidenceScore (T041)', () => {
  it('is high for fresh data and consistent signals', () => {
    const score = computeConfidenceScore({
      ...perfect,
      snapshotAgeMs: 1_000,
      scannerIntervalMs: 60_000,
    });
    expect(score).toBeGreaterThan(90);
  });

  it('is lower for stale data', () => {
    const fresh = computeConfidenceScore({
      ...perfect,
      snapshotAgeMs: 1_000,
      scannerIntervalMs: 60_000,
    });
    const stale = computeConfidenceScore({
      ...perfect,
      snapshotAgeMs: 600_000,
      scannerIntervalMs: 60_000,
    });
    expect(stale).toBeLessThan(fresh);
  });
});

describe('computeFinalScore', () => {
  it('blends opportunity (50%), safety (30%) and confidence (20%)', () => {
    expect(computeFinalScore(100, 100, 100)).toBeCloseTo(100, 5);
    expect(computeFinalScore(0, 0, 0)).toBeCloseTo(0, 5);
    expect(computeFinalScore(80, 60, 60)).toBeCloseTo(80 * 0.5 + 60 * 0.3 + 60 * 0.2, 5);
  });
});
