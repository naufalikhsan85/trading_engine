import { logger } from '../shared/utils/logger.js';
import { createGuardedRunner } from '../shared/utils/scheduler.js';
import type { ExecutionEngineService } from './execution.service.js';
import type { OrderTrackingService } from './orderTracking.service.js';

export class ExecutionScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly execution: ExecutionEngineService,
    private readonly intervalMs: number,
  ) {}

  start(): void {
    if (this.timer) return;
    logger.info({ intervalMs: this.intervalMs }, 'Execution scheduler started');

    const run = createGuardedRunner('execution', (now) => this.execution.run(now));

    run();
    this.timer = setInterval(run, this.intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      logger.info('Execution scheduler stopped');
    }
  }
}

export class OrderTrackingScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly orderTracking: OrderTrackingService,
    private readonly intervalMs: number,
  ) {}

  start(): void {
    if (this.timer) return;
    logger.info({ intervalMs: this.intervalMs }, 'Order tracking scheduler started');

    const run = createGuardedRunner('order-tracking', (now) => this.orderTracking.syncOpenOrders(now));

    run();
    this.timer = setInterval(run, this.intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      logger.info('Order tracking scheduler stopped');
    }
  }
}
