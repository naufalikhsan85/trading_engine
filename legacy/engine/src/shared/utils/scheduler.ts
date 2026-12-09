import { logger } from './logger.js';

/**
 * Wraps an async cycle function with a re-entrancy guard: if the previous invocation is still
 * running when the next interval fires (e.g. a slow exchange call made the cycle exceed its
 * interval), the new run is SKIPPED rather than started concurrently. Without this, two cycles
 * could read-modify the same orders/positions and double-act (e.g. duplicate entries). Errors are
 * logged and never reject, so the timer keeps firing.
 */
export function createGuardedRunner(
  label: string,
  fn: (now: Date) => Promise<unknown>,
): () => void {
  let running = false;
  return () => {
    if (running) {
      logger.warn({ scheduler: label }, 'Skipping scheduled run; previous cycle still in progress');
      return;
    }
    running = true;
    void fn(new Date())
      .catch((err: unknown) => {
        logger.error({ err, scheduler: label }, 'Scheduled run failed');
      })
      .finally(() => {
        running = false;
      });
  };
}
