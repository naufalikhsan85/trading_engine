import type { FastifyInstance } from 'fastify';
import { NAV_ITEMS } from '../shared/constants/navItems.js';
import { requireAuth } from '../portal/auth/auth.middleware.js';
import { MarketSnapshotsRepository } from '../db/repositories/marketSnapshotsRepository.js';
import { MarketSnapshotService } from './marketSnapshot.service.js';
import { db } from '../db/client.js';

export function registerScannerRoutes(app: FastifyInstance): void {
  const service = new MarketSnapshotService(new MarketSnapshotsRepository(db));

  app.get('/scanner', { onRequest: requireAuth }, async (_request, reply) => {
    const snapshots = await service.listRecent(50);
    return reply.view('scanner.ejs', {
      navItems: NAV_ITEMS,
      activeNav: 'scanner',
      snapshots,
      autoRefresh: true,
    });
  });
}
