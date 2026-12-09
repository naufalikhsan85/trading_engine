import { logger } from '../shared/utils/logger.js';
import { createGuardedRunner } from '../shared/utils/scheduler.js';
import type { HealthMonitorService } from './healthMonitor.service.js';
import type { ReconciliationEngineService } from './reconciliation.service.js';

export class HealthMonitorScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly healthMonitor: HealthMonitorService,
    private readonly intervalMs: number,
  ) {}

  start(): void {
    if (this.timer) return;
    logger.info({ intervalMs: this.intervalMs }, 'Health monitor scheduler started');

    const run = createGuardedRunner('health-monitor', (now) => this.healthMonitor.checkAll(now));

    run();
    this.timer = setInterval(run, this.intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      logger.info('Health monitor scheduler stopped');
    }
  }
}

export class ReconciliationScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly reconciliation: ReconciliationEngineService,
    private readonly intervalMs: number,
  ) {}

  start(): void {
    if (this.timer) return;
    logger.info({ intervalMs: this.intervalMs }, 'Reconciliation scheduler started');

    const run = createGuardedRunner('reconciliation', (now) => this.reconciliation.run(now));

    run();
    this.timer = setInterval(run, this.intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      logger.info('Reconciliation scheduler stopped');
    }
  }
}
