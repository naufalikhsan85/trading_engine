import type { BotStateRepository } from '../db/repositories/botStateRepository.js';
import type { PositionsRepository } from '../db/repositories/positionsRepository.js';
import type { TelegramService } from '../notifications/telegram.service.js';
import { logger } from '../shared/utils/logger.js';

/**
 * Liveness watchdog. Because all stop-losses are software-side, open positions are unprotected
 * whenever the bot is down. This detects, on boot, that the bot was offline long enough for its
 * heartbeat to go stale while live positions were open, and alerts the operator so they can review
 * positions that ran without protection. (A separate out-of-process watchdog — see scripts/watchdog.ts
 * — covers the case where the bot never comes back up.)
 */
export class WatchdogService {
  constructor(
    private readonly botStateRepository: BotStateRepository,
    private readonly positionsRepository: PositionsRepository,
    private readonly telegram: TelegramService,
    private readonly staleThresholdMs: number,
  ) {}

  async checkDowntimeOnBoot(now: Date): Promise<void> {
    const state = await this.botStateRepository.get();
    if (!state.lastHeartbeatAt) return; // first ever boot

    const gapMs = now.getTime() - new Date(state.lastHeartbeatAt).getTime();
    if (gapMs < this.staleThresholdMs) return;

    const openLive = await this.positionsRepository.listOpen('LIVE');
    if (openLive.length === 0) return;

    const minutes = Math.round(gapMs / 60_000);
    logger.warn({ gapMs, openLivePositions: openLive.length }, 'Detected unprotected downtime on boot');
    await this.telegram.sendMessage(
      `⚠️ Bot was offline ~${minutes}m with ${openLive.length} open LIVE position(s). ` +
        `Software stop-losses were INACTIVE during that time — review these positions now.`,
    );
  }
}
