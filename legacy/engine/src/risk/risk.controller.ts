import type { FastifyInstance } from 'fastify';
import { NAV_ITEMS } from '../shared/constants/navItems.js';
import { requireAuth } from '../portal/auth/auth.middleware.js';
import { db } from '../db/client.js';
import { BotStateRepository } from '../db/repositories/botStateRepository.js';
import { DailyPnlRepository } from '../db/repositories/dailyPnlRepository.js';
import { MonthlyPnlRepository } from '../db/repositories/monthlyPnlRepository.js';
import { SystemEventsRepository } from '../db/repositories/systemEventsRepository.js';
import { PortfolioSnapshotsRepository } from '../db/repositories/portfolioSnapshotsRepository.js';
import { PositionsRepository } from '../db/repositories/positionsRepository.js';
import { SettingsRepository } from '../db/repositories/settingsRepository.js';
import { MarketSnapshotsRepository } from '../db/repositories/marketSnapshotsRepository.js';
import { CurrencyConverter } from '../portfolio/conversion.js';
import { TelegramService } from '../notifications/telegram.service.js';
import { modeFromPaperFlag } from '../shared/enums/tradingMode.js';
import { RiskEngineService } from './risk.service.js';

export function registerRiskRoutes(app: FastifyInstance): void {
  const botStateRepository = new BotStateRepository(db);
  const dailyPnlRepository = new DailyPnlRepository(db);
  const monthlyPnlRepository = new MonthlyPnlRepository(db);
  const systemEventsRepository = new SystemEventsRepository(db);
  const settingsRepository = new SettingsRepository(db);
  const riskEngine = new RiskEngineService(
    new PortfolioSnapshotsRepository(db),
    new PositionsRepository(db),
    dailyPnlRepository,
    monthlyPnlRepository,
    botStateRepository,
    systemEventsRepository,
    settingsRepository,
    new CurrencyConverter(new MarketSnapshotsRepository(db)),
    new TelegramService(),
  );

  app.get('/settings/risk', { onRequest: requireAuth }, async (_request, reply) => {
    const settings = await settingsRepository.findLatest();
    const mode = modeFromPaperFlag(settings?.paperMode ?? true);
    const [botState, dailyPnl, monthlyPnl, recentEvents, exposure] = await Promise.all([
      botStateRepository.get(),
      dailyPnlRepository.listRecent(7, mode),
      monthlyPnlRepository.findByYearMonth(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, mode),
      systemEventsRepository.listRecent(20),
      riskEngine.checkExposure(),
    ]);

    return reply.view('riskStatus.ejs', {
      navItems: NAV_ITEMS,
      activeNav: 'risk-settings',
      botState,
      dailyPnl,
      monthlyPnl,
      recentEvents,
      exposure,
    });
  });
}
