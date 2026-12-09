import type { FastifyInstance } from 'fastify';
import { NAV_ITEMS } from '../shared/constants/navItems.js';
import { requireAuth } from '../portal/auth/auth.middleware.js';
import { PortfolioSnapshotsRepository } from '../db/repositories/portfolioSnapshotsRepository.js';
import { SettingsRepository } from '../db/repositories/settingsRepository.js';
import { db } from '../db/client.js';
import { modeFromPaperFlag } from '../shared/enums/tradingMode.js';

export function registerPortfolioRoutes(app: FastifyInstance): void {
  const repository = new PortfolioSnapshotsRepository(db);
  const settingsRepository = new SettingsRepository(db);

  app.get('/portfolio', { onRequest: requireAuth }, async (_request, reply) => {
    const settings = await settingsRepository.findLatest();
    const mode = modeFromPaperFlag(settings?.paperMode ?? true);
    const snapshots = await repository.listRecent(50, mode);
    const latest = snapshots[0];
    return reply.view('portfolio.ejs', {
      navItems: NAV_ITEMS,
      activeNav: 'portfolio',
      latest,
      snapshots,
      paperMode: settings?.paperMode ?? true,
      autoRefresh: true,
    });
  });
}
