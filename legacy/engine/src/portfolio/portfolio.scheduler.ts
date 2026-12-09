import { logger } from '../shared/utils/logger.js';
import { createGuardedRunner } from '../shared/utils/scheduler.js';
import type { PortfolioService } from './portfolio.service.js';

export class PortfolioScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly portfolio: PortfolioService,
    private readonly intervalMs: number,
  ) {}

  start(): void {
    if (this.timer) return;
    logger.info({ intervalMs: this.intervalMs }, 'Portfolio scheduler started');

    const run = createGuardedRunner('portfolio', (now) => this.portfolio.computeAndStoreSnapshot(now));

    run();
    this.timer = setInterval(run, this.intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      logger.info('Portfolio scheduler stopped');
    }
  }
}
