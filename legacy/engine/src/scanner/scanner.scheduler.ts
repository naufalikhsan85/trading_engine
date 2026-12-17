import { logger } from '../shared/utils/logger.js';
import { createGuardedRunner } from '../shared/utils/scheduler.js';
import type { ScannerService } from './scanner.service.js';

export class ScannerScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly scanner: ScannerService,
    private readonly intervalMs: number,
  ) {}

  start(): void {
    if (this.timer) return;

    logger.info({ intervalMs: this.intervalMs }, 'Scanner scheduler started');

    const run = createGuardedRunner('scanner', () => this.scanner.scanOnce());

    run();
    this.timer = setInterval(run, this.intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      logger.info('Scanner scheduler stopped');
    }
  }
}
