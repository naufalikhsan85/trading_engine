import type { FastifyInstance } from 'fastify';
import { NAV_ITEMS } from '../shared/constants/navItems.js';
import { requireAuth } from './auth/auth.middleware.js';

interface PlaceholderPage {
  href: string;
  navKey: string;
  title: string;
  phase: string;
}

const PLACEHOLDER_PAGES: readonly PlaceholderPage[] = [];

export function registerPlaceholderRoutes(app: FastifyInstance): void {
  for (const page of PLACEHOLDER_PAGES) {
    app.get(page.href, { onRequest: requireAuth }, async (_request, reply) => {
      return reply.view('placeholder.ejs', {
        navItems: NAV_ITEMS,
        activeNav: page.navKey,
        title: page.title,
        phase: page.phase,
      });
    });
  }
}
