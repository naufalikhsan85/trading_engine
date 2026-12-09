import { afterAll, describe, expect, it } from 'vitest';
import { RankingEngineService } from './ranking.service.js';
import { RankingsRepository } from '../db/repositories/rankingsRepository.js';
import { MarketSnapshotsRepository } from '../db/repositories/marketSnapshotsRepository.js';
import { OpportunitiesRepository } from '../db/repositories/opportunitiesRepository.js';
import { db, pool } from '../db/client.js';

describe('RankingEngineService', () => {
  const rankingsRepository = new RankingsRepository(db);
  const marketSnapshotsRepository = new MarketSnapshotsRepository(db);
  const opportunitiesRepository = new OpportunitiesRepository(db);
  const rankingEngine = new RankingEngineService(rankingsRepository, 60_000);

  afterAll(() => pool.end());

  it('T039-T042: computes scores, persists a ranking row, and assigns ranks', async () => {
    const now = new Date();

    const snapshotA = await marketSnapshotsRepository.create({
      exchange: 'BINANCE',
      symbol: 'AAATEST',
      bid: '100.00000000',
      ask: '100.10000000',
      spread: '0.10000000',
      volume24h: '20000000.00000000',
      volatility: '0.02000000',
      bidDepth: '30.00000000',
      askDepth: '30.00000000',
      imbalance: '0.00000000',
      snapshotTime: now,
    });
    const snapshotB = await marketSnapshotsRepository.create({
      exchange: 'BINANCE',
      symbol: 'BBBTEST',
      bid: '100.00000000',
      ask: '105.00000000',
      spread: '5.00000000',
      volume24h: '1000.00000000',
      volatility: '0.50000000',
      bidDepth: '0.10000000',
      askDepth: '0.10000000',
      imbalance: '0.90000000',
      snapshotTime: now,
    });

    const opportunityA = await opportunitiesRepository.create({
      exchange: 'BINANCE',
      symbol: 'AAATEST',
      spreadScore: '50.00',
      liquidityScore: '90.00',
      volatilityScore: '100.00',
      momentumScore: '50.00',
      depthScore: '90.00',
      fillProbability: '90.00',
    });
    const opportunityB = await opportunitiesRepository.create({
      exchange: 'BINANCE',
      symbol: 'BBBTEST',
      spreadScore: '5.00',
      liquidityScore: '5.00',
      volatilityScore: '5.00',
      momentumScore: '95.00',
      depthScore: '5.00',
      fillProbability: '5.00',
    });

    const since = new Date(now.getTime() - 1000);
    await rankingEngine.evaluate(opportunityA, snapshotA, now);
    await rankingEngine.evaluate(opportunityB, snapshotB, now);
    await rankingEngine.recomputeRanks(since);

    const top = await rankingsRepository.listTop(10);
    const a = top.find((r) => r.symbol === 'AAATEST');
    const b = top.find((r) => r.symbol === 'BBBTEST');
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(Number(a?.finalScore)).toBeGreaterThan(Number(b?.finalScore));
    expect(a?.rank).toBeLessThan(b?.rank ?? Infinity);
  });
});
