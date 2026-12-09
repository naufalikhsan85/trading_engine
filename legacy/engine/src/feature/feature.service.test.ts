import { afterAll, describe, expect, it } from 'vitest';
import { FeatureEngineService } from './feature.service.js';
import { MarketSnapshotsRepository } from '../db/repositories/marketSnapshotsRepository.js';
import { OpportunitiesRepository } from '../db/repositories/opportunitiesRepository.js';
import { db, pool } from '../db/client.js';

describe('FeatureEngineService', () => {
  const marketSnapshotsRepository = new MarketSnapshotsRepository(db);
  const opportunitiesRepository = new OpportunitiesRepository(db);
  const featureEngine = new FeatureEngineService(marketSnapshotsRepository, opportunitiesRepository);

  afterAll(() => pool.end());

  it('T033-T038: computes and stores scores for a snapshot', async () => {
    const snapshot = await marketSnapshotsRepository.create({
      exchange: 'BINANCE',
      symbol: 'BTCUSDT',
      bid: '100.00000000',
      ask: '100.50000000',
      spread: '0.50000000',
      volume24h: '5000000.00000000',
      volatility: '0.02000000',
      bidDepth: '10.00000000',
      askDepth: '8.00000000',
      imbalance: '0.11111111',
      snapshotTime: new Date(),
    });

    const opportunity = await featureEngine.evaluate(snapshot);

    expect(opportunity.exchange).toBe('BINANCE');
    expect(opportunity.symbol).toBe('BTCUSDT');
    for (const key of [
      'spreadScore',
      'liquidityScore',
      'volatilityScore',
      'momentumScore',
      'depthScore',
      'fillProbability',
    ] as const) {
      const value = Number(opportunity[key]);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(100);
    }
  });
});
