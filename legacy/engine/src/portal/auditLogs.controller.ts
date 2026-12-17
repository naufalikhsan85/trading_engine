import type { FastifyInstance } from 'fastify';
import { db } from '../db/client.js';
import { AuditLogsRepository } from '../db/repositories/auditLogsRepository.js';
import { requireAuth } from './auth/auth.middleware.js';
import { NAV_ITEMS } from '../shared/constants/navItems.js';

const AUDIT_LOGS_LIMIT = 100;

/** T071: lists audit log entries so trades and decisions can be traced. */
export function registerAuditLogsRoutes(app: FastifyInstance): void {
  const auditLogsRepository = new AuditLogsRepository(db);

  app.get('/audit-logs', { onRequest: requireAuth }, async (_request, reply) => {
    const logs = await auditLogsRepository.listRecent(AUDIT_LOGS_LIMIT);

    return reply.view('auditLogs.ejs', {
      navItems: NAV_ITEMS,
      activeNav: 'audit-logs',
      logs,
    });
  });
}
