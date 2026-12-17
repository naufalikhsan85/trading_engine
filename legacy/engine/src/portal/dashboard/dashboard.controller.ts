import type { FastifyInstance } from 'fastify';
import { NAV_ITEMS } from '../../shared/constants/navItems.js';
import { requireAuth } from '../auth/auth.middleware.js';
import { db } from '../../db/client.js';
import { BotStateRepository } from '../../db/repositories/botStateRepository.js';
import { DailyPnlRepository } from '../../db/repositories/dailyPnlRepository.js';
import { PortfolioSnapshotsRepository } from '../../db/repositories/portfolioSnapshotsRepository.js';
import { PositionsRepository } from '../../db/repositories/positionsRepository.js';
import { SettingsRepository } from '../../db/repositories/settingsRepository.js';
import { QUOTE_ASSET } from '../../portfolio/constants.js';
import type { ExchangeName } from '../../shared/enums/exchange.js';
import { modeFromPaperFlag } from '../../shared/enums/tradingMode.js';
import { formatAmount, notionalValue } from '../../shared/utils/money.js';

const RECENT_TRADES_LIMIT = 8;

export function registerDashboardRoutes(app: FastifyInstance): void {
  const portfolioSnapshotsRepository = new PortfolioSnapshotsRepository(db);
  const positionsRepository = new PositionsRepository(db);
  const dailyPnlRepository = new DailyPnlRepository(db);
  const botStateRepository = new BotStateRepository(db);
  const settingsRepository = new SettingsRepository(db);

  app.get('/dashboard', { onRequest: requireAuth }, async (_request, reply) => {
    const settings = await settingsRepository.findLatest();
    const mode = modeFromPaperFlag(settings?.paperMode ?? true);
    const [latestSnapshot, openPositions, closedPositions, todayPnl, botState] = await Promise.all([
      portfolioSnapshotsRepository.findLatest(mode),
      positionsRepository.listOpen(mode),
      positionsRepository.listClosed(mode),
      dailyPnlRepository.findByDate(new Date(), mode),
      botStateRepository.get(),
    ]);

    const recentTrades = closedPositions.slice(0, RECENT_TRADES_LIMIT).map((position) => {
      const quoteAsset = QUOTE_ASSET[position.exchange as ExchangeName] ?? '';
      return {
        position,
        quoteAsset,
        notional: formatAmount(notionalValue(position.entryPrice, position.quantity)),
        realizedPnl: formatAmount(position.realizedPnl),
      };
    });

    return reply.view('dashboard.ejs', {
      navItems: NAV_ITEMS,
      activeNav: 'dashboard',
      autoRefresh: true,
      totalEquity: latestSnapshot?.totalEquity ?? null,
      openPositionsCount: openPositions.length,
      closedPositionsCount: closedPositions.length,
      realizedPnlToday: todayPnl?.realizedPnl ?? '0',
      isPaused: botState.isPaused,
      pauseReason: botState.pauseReason,
      paperMode: settings?.paperMode ?? true,
      recentTrades,
    });
  });
}
