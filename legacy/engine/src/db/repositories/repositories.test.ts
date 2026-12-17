import { afterAll, describe, expect, it } from 'vitest';
import { db, pool } from '../client.js';
import { SettingsRepository } from './settingsRepository.js';
import { OrdersRepository } from './ordersRepository.js';
import { PositionsRepository } from './positionsRepository.js';
import { BalancesRepository } from './balancesRepository.js';
import { AuditLogsRepository } from './auditLogsRepository.js';
import { FillsRepository } from './fillsRepository.js';
import { PositionEventsRepository } from './positionEventsRepository.js';
import { TradeJournalRepository } from './tradeJournalRepository.js';

const settingsRepo = new SettingsRepository(db);
const ordersRepo = new OrdersRepository(db);
const positionsRepo = new PositionsRepository(db);
const balancesRepo = new BalancesRepository(db);
const auditLogsRepo = new AuditLogsRepository(db);
const fillsRepo = new FillsRepository(db);
const positionEventsRepo = new PositionEventsRepository(db);
const tradeJournalRepo = new TradeJournalRepository(db);

afterAll(async () => {
  await pool.end();
});

describe('SettingsRepository', () => {
  it('creates, reads, and updates settings', async () => {
    const created = await settingsRepo.create({
      activeCapitalPct: '50',
      reserveCapitalPct: '50',
      minScore: '70',
      minConfidence: '60',
      dailyStopLoss: '1',
      weeklyStopLoss: '3',
      monthlyStopLoss: '5',
      maxPairExposure: '20',
      maxActiveExposure: '50',
      maxOpenPositions: 3,
      paperMode: true,
    });
    expect(created.id).toBeGreaterThan(0);

    const found = await settingsRepo.findById(created.id);
    expect(found?.minScore).toBe('70.00');

    const updated = await settingsRepo.update(created.id, { minScore: '75' });
    expect(updated?.minScore).toBe('75.00');

    const latest = await settingsRepo.findLatest();
    expect(latest).toBeDefined();
  });
});

describe('OrdersRepository', () => {
  it('creates, reads, lists, and updates orders', async () => {
    const exchangeOrderId = `test-${Date.now()}`;
    const created = await ordersRepo.create({
      exchange: 'BINANCE',
      exchangeOrderId,
      symbol: 'BTCUSDT',
      side: 'BUY',
      price: '50000',
      quantity: '0.001',
      status: 'PLACED',
    });
    expect(created.id).toBeGreaterThan(0);

    const found = await ordersRepo.findById(created.id);
    expect(found?.symbol).toBe('BTCUSDT');

    const byExchangeId = await ordersRepo.findByExchangeOrderId(exchangeOrderId);
    expect(byExchangeId?.id).toBe(created.id);

    const placed = await ordersRepo.listByStatus('PLACED');
    expect(placed.some((o) => o.id === created.id)).toBe(true);

    const updated = await ordersRepo.updateStatus(created.id, 'FILLED', '0.001');
    expect(updated?.status).toBe('FILLED');
    expect(updated?.filledQuantity).toBe('0.00100000');
  });
});

describe('PositionsRepository', () => {
  it('creates, reads, lists, and updates positions', async () => {
    const created = await positionsRepo.create({
      exchange: 'BINANCE',
      symbol: 'BTCUSDT',
      side: 'BUY',
      entryPrice: '50000',
      quantity: '0.001',
      status: 'OPEN',
    });
    expect(created.id).toBeGreaterThan(0);

    const found = await positionsRepo.findById(created.id);
    expect(found?.status).toBe('OPEN');

    const open = await positionsRepo.listByStatus('OPEN');
    expect(open.some((p) => p.id === created.id)).toBe(true);

    const updated = await positionsRepo.update(created.id, {
      status: 'CLOSED',
      exitPrice: '51000',
      realizedPnl: '1',
      closedAt: new Date(),
    });
    expect(updated?.status).toBe('CLOSED');
  });
});

describe('BalancesRepository', () => {
  it('creates, reads, and lists balance snapshots', async () => {
    const snapshotTime = new Date();
    const created = await balancesRepo.create({
      exchange: 'BINANCE',
      asset: 'USDT',
      available: '1000',
      locked: '0',
      total: '1000',
      snapshotTime,
    });
    expect(created.id).toBeGreaterThan(0);

    const found = await balancesRepo.findById(created.id);
    expect(found?.asset).toBe('USDT');

    const latest = await balancesRepo.findLatestByExchangeAndAsset('BINANCE', 'USDT');
    expect(latest?.id).toBe(created.id);

    const list = await balancesRepo.listByExchange('BINANCE');
    expect(list.some((b) => b.id === created.id)).toBe(true);
  });
});

describe('AuditLogsRepository', () => {
  it('creates and lists audit logs', async () => {
    const created = await auditLogsRepo.create({
      eventType: 'TEST_EVENT',
      entityType: 'TEST',
      entityId: '1',
      message: 'unit test entry',
      metadataJson: { symbol: 'BTCUSDT', score: 88 },
    });
    expect(created.id).toBeGreaterThan(0);

    const recent = await auditLogsRepo.listRecent(10);
    expect(recent.some((a) => a.id === created.id)).toBe(true);
  });
});

describe('FillsRepository', () => {
  it('T052/T055: creates and lists fills for an order', async () => {
    const order = await ordersRepo.create({
      exchange: 'BINANCE',
      symbol: 'BTCUSDT',
      side: 'BUY',
      price: '50000',
      quantity: '0.001',
      status: 'FILLED',
      filledQuantity: '0.001',
    });

    const fill = await fillsRepo.create({
      exchange: 'BINANCE',
      orderId: order.id,
      symbol: 'BTCUSDT',
      side: 'BUY',
      price: '50000',
      quantity: '0.001',
      feeAsset: 'USDT',
      executedAt: new Date(),
    });
    expect(fill.id).toBeGreaterThan(0);

    const byOrder = await fillsRepo.listByOrderId(order.id);
    expect(byOrder.some((f) => f.id === fill.id)).toBe(true);
  });
});

describe('PositionEventsRepository', () => {
  it('T053: creates and lists position events', async () => {
    const position = await positionsRepo.create({
      exchange: 'BINANCE',
      symbol: 'BTCUSDT',
      side: 'BUY',
      entryPrice: '50000',
      quantity: '0.001',
      status: 'CLOSED',
    });

    const event = await positionEventsRepo.create({
      positionId: position.id,
      eventType: 'OPENED',
      message: 'unit test position opened',
    });
    expect(event.id).toBeGreaterThan(0);

    const events = await positionEventsRepo.listByPositionId(position.id);
    expect(events.some((e) => e.id === event.id)).toBe(true);
  });
});

describe('TradeJournalRepository', () => {
  it('T054: creates and finds a trade journal entry with reasons saved', async () => {
    const position = await positionsRepo.create({
      exchange: 'BINANCE',
      symbol: 'BTCUSDT',
      side: 'BUY',
      entryPrice: '50000',
      quantity: '0.001',
      status: 'CLOSED',
    });

    const entry = await tradeJournalRepo.create({
      positionId: position.id,
      exchange: 'BINANCE',
      symbol: 'BTCUSDT',
      opportunityScore: '85',
      safetyScore: '70',
      confidenceScore: '65',
      reasonJson: { reasons: ['high_volume', 'healthy_spread', 'strong_liquidity'] },
    });
    expect(entry.id).toBeGreaterThan(0);

    const found = await tradeJournalRepo.findByPositionId(position.id);
    expect(found?.reasonJson).toEqual({ reasons: ['high_volume', 'healthy_spread', 'strong_liquidity'] });
  });
});
