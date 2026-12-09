/**
 * Out-of-process liveness watchdog. Run this as a SEPARATE process (cron / systemd timer) so it can
 * detect when the main AOH bot has died — the one case the in-process watchdog cannot cover, since a
 * dead bot can't alert about itself. All stop-losses are software-side, so a dead bot = unprotected
 * open positions.
 *
 * It only ALERTS (it does not auto-flatten): auto-selling positions from an external process is a
 * destructive action that must be deliberately enabled and tested first. The operator gets a loud
 * Telegram alert and intervenes.
 *
 * Usage: schedule it to run every ~2 minutes via cron or a systemd timer, e.g.
 *   cd /opt/aoh && npx tsx scripts/watchdog.ts
 */
import { pool } from '../src/db/client.js';
import { TelegramService } from '../src/notifications/telegram.service.js';
import { logger } from '../src/shared/utils/logger.js';

const STALE_THRESHOLD_MS = 120_000;

async function main(): Promise<void> {
  const stateResult = await pool.query<{ last_heartbeat_at: Date | null }>(
    'SELECT last_heartbeat_at FROM bot_state WHERE id = 1',
  );
  const lastHeartbeat = stateResult.rows[0]?.last_heartbeat_at ?? null;

  if (!lastHeartbeat) {
    logger.info('Watchdog: no heartbeat recorded yet, nothing to check');
    return;
  }

  const gapMs = Date.now() - new Date(lastHeartbeat).getTime();
  if (gapMs < STALE_THRESHOLD_MS) {
    logger.info({ gapMs }, 'Watchdog: bot heartbeat is fresh');
    return;
  }

  const openResult = await pool.query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM positions WHERE mode = 'LIVE' AND status IN ('OPEN','PARTIAL','EXITING')",
  );
  const openLive = Number(openResult.rows[0]?.count ?? '0');
  const minutes = Math.round(gapMs / 60_000);

  logger.warn({ gapMs, openLive }, 'Watchdog: bot heartbeat is STALE');
  await new TelegramService().sendMessage(
    `🚨 WATCHDOG: AOH bot heartbeat stale ~${minutes}m (process likely DOWN). ` +
      `${openLive} open LIVE position(s) are UNPROTECTED (software stop-losses offline). Intervene now.`,
  );
}

main()
  .catch((err: unknown) => {
    logger.error({ err }, 'Watchdog run failed');
    process.exitCode = 1;
  })
  .finally(() => {
    void pool.end();
  });
