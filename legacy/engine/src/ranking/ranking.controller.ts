import type { FastifyInstance } from 'fastify';
import { NAV_ITEMS } from '../shared/constants/navItems.js';
import { requireAuth } from '../portal/auth/auth.middleware.js';
import { RankingsRepository } from '../db/repositories/rankingsRepository.js';
import { RankingBoardService } from './rankingBoard.service.js';
import { db } from '../db/client.js';

export function registerRankingRoutes(app: FastifyInstance): void {
  const service = new RankingBoardService(new RankingsRepository(db));

  app.get('/opportunities', { onRequest: requireAuth }, async (_request, reply) => {
    const rankings = await service.listTop(20);
    return reply.view('opportunities.ejs', {
      navItems: NAV_ITEMS,
      activeNav: 'opportunities',
      rankings,
      autoRefresh: true,
    });
  });
}
