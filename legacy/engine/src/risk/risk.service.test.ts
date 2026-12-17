import { afterAll, describe, expect, it } from 'vitest';
import { RiskEngineService } from './risk.service.js';
import { CurrencyConverter } from '../portfolio/conversion.js';
import { db, pool } from '../db/client.js';
import { BotStateRepository } from '../db/repositories/botStateRepository.js';
import { DailyPnlRepository } from '../db/repositories/dailyPnlRepository.js';
import { MonthlyPnlRepository } from '../db/repositories/monthlyPnlRepository.js';
import { MarketSnapshotsRepository } from '../db/repositories/marketSnapshotsRepository.js';
import { PortfolioSnapshotsRepository } from '../db/repositories/portfolioSnapshotsRepository.js';
import { PositionsRepository } from '../db/repositories/positionsRepository.js';
import { SettingsRepository } from '../db/repositories/settingsRepository.js';
import { SystemEventsRepository } from '../db/repositories/systemEventsRepository.js';
import { TelegramService } from '../notifications/telegram.service.js';

describe('RiskEngineService', () => {
  const botStateRepository = new BotStateRepository(db);
  const dailyPnlRepository = new DailyPnlRepository(db);
  const monthlyPnlRepository = new MonthlyPnlRepository(db);
  const portfolioSnapshotsRepository = new PortfolioSnapshotsRepository(db);
  const settingsRepository = new SettingsRepository(db);
  const systemEventsRepository = new SystemEventsRepository(db);

  const riskEngine = new RiskEngineService(
    portfolioSnapshotsRepository,
    new PositionsRepository(db),
    dailyPnlRepository,
    monthlyPnlRepository,
    botStateRepository,
    systemEventsRepository,
    settingsRepository,
    new CurrencyConverter(new MarketSnapshotsRepository(db)),
    new TelegramService(),
  );

  afterAll(() => pool.end());

  it('T047: checkExposure returns exposure usage and respects configured limits', async () => {
    const existing = await settingsRepository.findLatest();
    if (!existing) {
      await settingsRepository.create({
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
    }

    const exposure = await riskEngine.checkExposure();
    expect(exposure.equity).toBeGreaterThanOrEqual(0);
    expect(exposure.maxOpenPositions).toBe(3);
    expect(exposure.canOpenNewPosition).toBe(true);
  });

  it('T048-T051: a large equity drop trips the daily stop loss and pauses the bot', async () => {
    await botStateRepository.update({ isPaused: false, pauseReason: null, killSwitchTriggered: false });

    const now = new Date();
    const yesterday = new Date(now);
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    yesterday.setUTCHours(0, 0, 0, 0);

    await dailyPnlRepository.upsertForDate(yesterday, 'PAPER', {
      realizedPnl: '0',
      unrealizedPnl: '0',
      equity: '110',
      returnPct: '0',
    });

    await portfolioSnapshotsRepository.create({
      mode: 'PAPER',
      totalEquity: '100',
      activeCapital: '50',
      reserveCapital: '50',
      realizedPnl: '0',
      unrealizedPnl: '0',
      snapshotTime: now,
    });

    await riskEngine.evaluate(now);

    const botState = await botStateRepository.get();
    expect(botState.isPaused).toBe(true);
    expect(botState.pauseReason).toContain('stop loss');

    const events = await systemEventsRepository.listRecent(5);
    expect(events.some((e) => e.source === 'risk-engine')).toBe(true);

    const today = await dailyPnlRepository.findByDate(now, 'PAPER');
    expect(today?.equity).toBe('100.00000000');
    expect(Number(today?.returnPct)).toBeCloseTo(-9.0909, 3);
  });
});
