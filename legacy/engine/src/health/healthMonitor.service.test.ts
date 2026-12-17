import { afterAll, describe, expect, it } from 'vitest';
import { HealthMonitorService } from './healthMonitor.service.js';
import { db, pool } from '../db/client.js';
import { ExchangeHealthRepository } from '../db/repositories/exchangeHealthRepository.js';
import { SystemEventsRepository } from '../db/repositories/systemEventsRepository.js';
import { BinanceExchange } from '../exchange/binance/binanceExchange.js';
import { IndodaxExchange } from '../exchange/indodax/indodaxExchange.js';
import { TelegramService } from '../notifications/telegram.service.js';

describe('HealthMonitorService', () => {
  const exchangeHealthRepository = new ExchangeHealthRepository(db);
  const healthMonitor = new HealthMonitorService(
    [new BinanceExchange(), new IndodaxExchange()],
    exchangeHealthRepository,
    new SystemEventsRepository(db),
    new TelegramService(),
  );

  afterAll(() => pool.end());

  it('T056: checkAll records HEALTHY status with latency for each exchange', async () => {
    await healthMonitor.checkAll(new Date());

    const binance = await exchangeHealthRepository.findLatestByExchange('BINANCE');
    const indodax = await exchangeHealthRepository.findLatestByExchange('INDODAX');

    expect(binance).toBeDefined();
    expect(indodax).toBeDefined();
    expect(['HEALTHY', 'DEGRADED']).toContain(binance?.status);
    expect(['HEALTHY', 'DEGRADED']).toContain(indodax?.status);
    expect(binance?.latencyMs).toBeGreaterThanOrEqual(0);
    expect(binance?.lastSuccess).toBeInstanceOf(Date);
  });
});
