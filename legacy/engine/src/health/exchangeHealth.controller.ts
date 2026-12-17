import type { FastifyInstance } from 'fastify';
import { db } from '../db/client.js';
import { ExchangeHealthRepository } from '../db/repositories/exchangeHealthRepository.js';
import { ReconciliationLogsRepository } from '../db/repositories/reconciliationLogsRepository.js';
import { requireAuth } from '../portal/auth/auth.middleware.js';
import { EXCHANGES } from '../shared/enums/exchange.js';
import { NAV_ITEMS } from '../shared/constants/navItems.js';

const RECONCILIATION_LOG_LIMIT = 50;

export function registerExchangeHealthRoutes(app: FastifyInstance): void {
  const exchangeHealthRepository = new ExchangeHealthRepository(db);
  const reconciliationLogsRepository = new ReconciliationLogsRepository(db);

  app.get('/exchange-health', { onRequest: requireAuth }, async (_request, reply) => {
    const latest = await Promise.all(
      EXCHANGES.map((exchange) => exchangeHealthRepository.findLatestByExchange(exchange)),
    );
    const reconciliationLogs = await reconciliationLogsRepository.listRecent(RECONCILIATION_LOG_LIMIT);

    return reply.view('exchangeHealth.ejs', {
      navItems: NAV_ITEMS,
      activeNav: 'exchange-health',
      health: latest.filter((h) => h !== undefined),
      reconciliationLogs,
    });
  });
}
