import { afterAll, describe, expect, it } from 'vitest';
import { PortfolioService } from './portfolio.service.js';
import { MarketSnapshotsRepository } from '../db/repositories/marketSnapshotsRepository.js';
import { PositionsRepository } from '../db/repositories/positionsRepository.js';
import { PortfolioSnapshotsRepository } from '../db/repositories/portfolioSnapshotsRepository.js';
import { SettingsRepository } from '../db/repositories/settingsRepository.js';
import { BinanceExchange } from '../exchange/binance/binanceExchange.js';
import { IndodaxExchange } from '../exchange/indodax/indodaxExchange.js';
import { db, pool } from '../db/client.js';

describe('PortfolioService', () => {
  const portfolioService = new PortfolioService(
    [new BinanceExchange(), new IndodaxExchange()],
    new MarketSnapshotsRepository(db),
    new PositionsRepository(db),
    new PortfolioSnapshotsRepository(db),
    new SettingsRepository(db),
    10_000,
  );
  const portfolioSnapshotsRepository = new PortfolioSnapshotsRepository(db);

  afterAll(() => pool.end());

  it('T044-T045: computes total equity across exchanges and stores a snapshot', async () => {
    const snapshot = await portfolioService.computeAndStoreSnapshot(new Date());

    expect(Number(snapshot.totalEquity)).toBeGreaterThanOrEqual(0);
    expect(Number(snapshot.activeCapital)).toBeCloseTo(Number(snapshot.totalEquity) * 0.5, 4);
    expect(Number(snapshot.reserveCapital)).toBeCloseTo(Number(snapshot.totalEquity) * 0.5, 4);

    const latest = await portfolioSnapshotsRepository.findLatest();
    expect(latest?.id).toBe(snapshot.id);
  });
});
