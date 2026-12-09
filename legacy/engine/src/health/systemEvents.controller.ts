import type { FastifyInstance } from 'fastify';
import { db } from '../db/client.js';
import { SystemEventsRepository } from '../db/repositories/systemEventsRepository.js';
import { requireAuth } from '../portal/auth/auth.middleware.js';
import { NAV_ITEMS } from '../shared/constants/navItems.js';

const SYSTEM_EVENTS_LIMIT = 100;

export function registerSystemEventsRoutes(app: FastifyInstance): void {
  const systemEventsRepository = new SystemEventsRepository(db);

  app.get('/system-events', { onRequest: requireAuth }, async (_request, reply) => {
    const events = await systemEventsRepository.listRecent(SYSTEM_EVENTS_LIMIT);

    return reply.view('systemEvents.ejs', {
      navItems: NAV_ITEMS,
      activeNav: 'system-events',
      events,
    });
  });
}
