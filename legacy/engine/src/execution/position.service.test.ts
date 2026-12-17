import { afterAll, describe, expect, it } from 'vitest';
import { PositionManagerService } from './position.service.js';
import { db, pool } from '../db/client.js';
import { PositionEventsRepository } from '../db/repositories/positionEventsRepository.js';
import { PositionsRepository } from '../db/repositories/positionsRepository.js';

describe('PositionManagerService', () => {
  const positionsRepository = new PositionsRepository(db);
  const positionEventsRepository = new PositionEventsRepository(db);
  const positionManager = new PositionManagerService(positionsRepository, positionEventsRepository);

  afterAll(() => pool.end());

  it('T053: openPosition creates a position and logs an OPENED event', async () => {
    const position = await positionManager.openPosition({
      exchange: 'BINANCE',
      symbol: 'BTCUSDT',
      side: 'BUY',
      entryPrice: '50000',
      quantity: '0.01',
      status: 'OPEN',
      openedAt: new Date(),
    });

    expect(position.id).toBeGreaterThan(0);
    expect(position.status).toBe('OPEN');

    const events = await positionEventsRepository.listByPositionId(position.id);
    expect(events.some((e) => e.eventType === 'OPENED')).toBe(true);

    await positionManager.closePosition(position, '50000', new Date());
  });

  it('T053: updateUnrealizedPnl marks the position to market', async () => {
    const position = await positionManager.openPosition({
      exchange: 'BINANCE',
      symbol: 'ETHUSDT',
      side: 'BUY',
      entryPrice: '2000',
      quantity: '1',
      status: 'OPEN',
      openedAt: new Date(),
    });

    const updated = await positionManager.updateUnrealizedPnl(position, '2100');
    expect(updated.unrealizedPnl).toBe('100.00000000');

    await positionManager.closePosition(updated, '2100', new Date());
  });

  it('T053: closePosition marks the position CLOSED with realized PnL and logs a CLOSED event', async () => {
    const position = await positionManager.openPosition({
      exchange: 'BINANCE',
      symbol: 'SOLUSDT',
      side: 'BUY',
      entryPrice: '100',
      quantity: '2',
      status: 'OPEN',
      openedAt: new Date(),
    });

    const closed = await positionManager.closePosition(position, '110', new Date());
    expect(closed.status).toBe('CLOSED');
    // gross (110-100)*2 = 20, minus Binance taker fees (200+220)*0.001 = 0.42 -> net 19.58
    expect(closed.realizedPnl).toBe('19.58000000');
    expect(closed.exitPrice).toBe('110.00000000');

    const events = await positionEventsRepository.listByPositionId(position.id);
    expect(events.some((e) => e.eventType === 'CLOSED')).toBe(true);
  });
});
