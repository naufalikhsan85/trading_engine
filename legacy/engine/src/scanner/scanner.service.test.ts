import { afterAll, describe, expect, it } from 'vitest';
import { ScannerService } from './scanner.service.js';
import { MarketSnapshotsRepository } from '../db/repositories/marketSnapshotsRepository.js';
import { BinanceExchange } from '../exchange/binance/binanceExchange.js';
import { IndodaxExchange } from '../exchange/indodax/indodaxExchange.js';
import { db, pool } from '../db/client.js';

describe('ScannerService', () => {
  const repository = new MarketSnapshotsRepository(db);
  const scanner = new ScannerService([new BinanceExchange(), new IndodaxExchange()], repository, {
    BINANCE: ['BTCUSDT'],
    INDODAX: ['btc_idr'],
  });

  afterAll(() => pool.end());

  it('T029-T031: scans Binance and Indodax and stores snapshots', async () => {
    await scanner.scanOnce();

    const snapshots = await repository.listRecent(10);
    expect(snapshots.length).toBeGreaterThanOrEqual(2);

    const exchanges = new Set(snapshots.map((s) => s.exchange));
    expect(exchanges.has('BINANCE')).toBe(true);
    expect(exchanges.has('INDODAX')).toBe(true);
  });
});
