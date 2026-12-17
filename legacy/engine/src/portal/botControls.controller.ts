import type { FastifyInstance } from 'fastify';
import { db } from '../db/client.js';
import { AuditLogsRepository } from '../db/repositories/auditLogsRepository.js';
import { BotStateRepository } from '../db/repositories/botStateRepository.js';
import { TelegramService } from '../notifications/telegram.service.js';
import { requireAuth } from './auth/auth.middleware.js';
import { NAV_ITEMS } from '../shared/constants/navItems.js';

/** T070: lets an operator review and manually resume the bot after a circuit-breaker pause. */
export function registerBotControlsRoutes(app: FastifyInstance): void {
  const botStateRepository = new BotStateRepository(db);
  const auditLogsRepository = new AuditLogsRepository(db);
  const telegram = new TelegramService();

  app.get('/bot', { onRequest: requireAuth }, async (_request, reply) => {
    const botState = await botStateRepository.get();

    return reply.view('bot.ejs', {
      navItems: NAV_ITEMS,
      activeNav: 'bot-controls',
      botState,
      resumed: false,
    });
  });

  app.post('/bot/resume', { onRequest: requireAuth }, async (_request, reply) => {
    const previous = await botStateRepository.get();
    const botState = await botStateRepository.update({
      isPaused: false,
      pauseReason: null,
      killSwitchTriggered: false,
      consecutiveLosses: 0,
    });

    await auditLogsRepository.create({
      eventType: 'BOT_RESUMED',
      entityType: 'bot_state',
      entityId: String(botState.id),
      message: `Bot resumed manually (previous pause reason: ${previous.pauseReason ?? 'none'})`,
      metadataJson: { previousPauseReason: previous.pauseReason },
    });
    await telegram.sendMessage('Bot Resumed: trading has been manually resumed after review.');

    return reply.view('bot.ejs', {
      navItems: NAV_ITEMS,
      activeNav: 'bot-controls',
      botState,
      resumed: true,
    });
  });
}
