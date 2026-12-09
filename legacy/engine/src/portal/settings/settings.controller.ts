import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { AuditLogsRepository } from '../../db/repositories/auditLogsRepository.js';
import { PositionsRepository } from '../../db/repositories/positionsRepository.js';
import { SettingsRepository } from '../../db/repositories/settingsRepository.js';
import { TelegramService } from '../../notifications/telegram.service.js';
import { NAV_ITEMS } from '../../shared/constants/navItems.js';
import { modeFromPaperFlag } from '../../shared/enums/tradingMode.js';
import { requireAuth } from '../auth/auth.middleware.js';
import { SettingsService } from './settings.service.js';

const settingsService = new SettingsService(new SettingsRepository(db));
const auditLogsRepository = new AuditLogsRepository(db);
const positionsRepository = new PositionsRepository(db);
const telegram = new TelegramService();

const settingsFormSchema = z.object({
  activeCapitalPct: z.coerce.number().min(0).max(100),
  reserveCapitalPct: z.coerce.number().min(0).max(100),
  minScore: z.coerce.number().min(0).max(100),
  minConfidence: z.coerce.number().min(0).max(100),
  dailyStopLoss: z.coerce.number().min(0).max(100),
  weeklyStopLoss: z.coerce.number().min(0).max(100),
  monthlyStopLoss: z.coerce.number().min(0).max(100),
  maxPairExposure: z.coerce.number().min(0).max(100),
  maxActiveExposure: z.coerce.number().min(0).max(100),
  maxOpenPositions: z.coerce.number().int().min(1),
  paperMode: z.union([z.literal('on'), z.undefined()]),
});

export function registerSettingsRoutes(app: FastifyInstance): void {
  app.get('/settings', { onRequest: requireAuth }, async (_request, reply) => {
    const settings = await settingsService.getOrCreate();
    return reply.view('settings.ejs', {
      navItems: NAV_ITEMS,
      activeNav: 'settings',
      settings,
      saved: false,
      error: null,
    });
  });

  app.post('/settings', { onRequest: requireAuth }, async (request, reply) => {
    const current = await settingsService.getOrCreate();
    const parsed = settingsFormSchema.safeParse(request.body);

    if (!parsed.success) {
      return reply.view('settings.ejs', {
        navItems: NAV_ITEMS,
        activeNav: 'settings',
        settings: current,
        saved: false,
        error: parsed.error.issues.map((i) => i.message).join(', '),
      });
    }

    const v = parsed.data;
    const newPaperMode = v.paperMode === 'on';

    // Guard (F): switching trading mode while positions are open would strand them — the engine only
    // manages positions of the active mode, so the abandoned mode's positions stop getting SL/TP.
    if (newPaperMode !== current.paperMode) {
      const currentMode = modeFromPaperFlag(current.paperMode);
      const openInCurrentMode = await positionsRepository.listOpen(currentMode);
      if (openInCurrentMode.length > 0) {
        return reply.view('settings.ejs', {
          navItems: NAV_ITEMS,
          activeNav: 'settings',
          settings: current,
          saved: false,
          error: `Cannot switch mode: ${openInCurrentMode.length} open ${currentMode} position(s). Close them first so they are not left unmanaged.`,
        });
      }
    }

    const updated = await settingsService.update(current.id, {
      activeCapitalPct: String(v.activeCapitalPct),
      reserveCapitalPct: String(v.reserveCapitalPct),
      minScore: String(v.minScore),
      minConfidence: String(v.minConfidence),
      dailyStopLoss: String(v.dailyStopLoss),
      weeklyStopLoss: String(v.weeklyStopLoss),
      monthlyStopLoss: String(v.monthlyStopLoss),
      maxPairExposure: String(v.maxPairExposure),
      maxActiveExposure: String(v.maxActiveExposure),
      maxOpenPositions: v.maxOpenPositions,
      paperMode: newPaperMode,
    });

    if (newPaperMode !== current.paperMode) {
      const mode = newPaperMode ? 'PAPER' : 'LIVE';
      await auditLogsRepository.create({
        eventType: 'TRADING_MODE_CHANGED',
        entityType: 'settings',
        entityId: current.id.toString(),
        message: `Trading mode switched to ${mode}`,
        metadataJson: { paperMode: newPaperMode },
      });
      await telegram.sendMessage(`Trading Mode Changed: now running in ${mode} mode`);
    }

    return reply.view('settings.ejs', {
      navItems: NAV_ITEMS,
      activeNav: 'settings',
      settings: updated ?? current,
      saved: true,
      error: null,
    });
  });
}
