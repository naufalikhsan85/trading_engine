import { logger } from '../shared/utils/logger.js';
import { createGuardedRunner } from '../shared/utils/scheduler.js';
import type { RiskEngineService } from './risk.service.js';

export class RiskScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly risk: RiskEngineService,
    private readonly intervalMs: number,
  ) {}

  start(): void {
    if (this.timer) return;
    logger.info({ intervalMs: this.intervalMs }, 'Risk scheduler started');

    const run = createGuardedRunner('risk', (now) => this.risk.evaluate(now));

    run();
    this.timer = setInterval(run, this.intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      logger.info('Risk scheduler stopped');
    }
  }
}
