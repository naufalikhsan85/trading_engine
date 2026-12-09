import { afterAll, describe, expect, it } from 'vitest';
import { ReconciliationEngineService } from './reconciliation.service.js';
import { db, pool } from '../db/client.js';
import { BalancesRepository } from '../db/repositories/balancesRepository.js';
import { BotStateRepository } from '../db/repositories/botStateRepository.js';
import { OrdersRepository } from '../db/repositories/ordersRepository.js';
import { PositionsRepository } from '../db/repositories/positionsRepository.js';
import { ReconciliationLogsRepository } from '../db/repositories/reconciliationLogsRepository.js';
import { SystemEventsRepository } from '../db/repositories/systemEventsRepository.js';
import { BinanceExchange } from '../exchange/binance/binanceExchange.js';
import { IndodaxExchange } from '../exchange/indodax/indodaxExchange.js';
import { TelegramService } from '../notifications/telegram.service.js';

describe('ReconciliationEngineService', () => {
  const reconciliationLogsRepository = new ReconciliationLogsRepository(db);
  const reconciliation = new ReconciliationEngineService(
    [new BinanceExchange(), new IndodaxExchange()],
    new OrdersRepository(db),
    new PositionsRepository(db),
    new BalancesRepository(db),
    reconciliationLogsRepository,
    new BotStateRepository(db),
    new SystemEventsRepository(db),
    new TelegramService(),
  );

  afterAll(() => pool.end());

  it('T057-T059: run records order, balance, and position reconciliation results per exchange', async () => {
    await reconciliation.run(new Date());

    const logs = await reconciliationLogsRepository.listRecent(20);
    const types = logs.map((l) => (l.details as { type: string } | null)?.type);

    expect(types).toContain('ORDERS');
    expect(types).toContain('BALANCES');
    expect(types).toContain('POSITIONS');

    const balanceLogs = logs.filter((l) => (l.details as { type: string } | null)?.type === 'BALANCES');
    expect(balanceLogs.every((l) => l.status === 'SUCCESS')).toBe(true);
  });
});
