export type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Token bucket: `capacity` tokens, refilled continuously at `perMinute / 60` per second. */
export class TokenBucket {
  private tokens: number;
  private last: number;
  private pausedUntil = 0;

  constructor(
    private readonly capacity: number,
    private readonly perMinute: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: Sleep = realSleep,
  ) {
    this.tokens = capacity;
    this.last = now();
  }

  /** Returns 0 if `cost` tokens were taken, else the ms to wait before trying again. */
  tryTake(cost: number): number {
    const t = this.now();
    if (t < this.pausedUntil) return this.pausedUntil - t;
    this.tokens = Math.min(this.capacity, this.tokens + ((t - this.last) / 60_000) * this.perMinute);
    this.last = t;
    if (this.tokens >= cost) {
      this.tokens -= cost;
      return 0;
    }
    return Math.ceil(((cost - this.tokens) / this.perMinute) * 60_000);
  }

  async take(cost = 1): Promise<void> {
    if (cost > this.capacity) throw new Error(`cost ${cost} exceeds bucket capacity ${this.capacity}`);
    for (;;) {
      const wait = this.tryTake(cost);
      if (wait === 0) return;
      await this.sleep(wait);
    }
  }

  /** Stop all takes until `ms` from now (used after 429/418). */
  pause(ms: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, this.now() + ms);
  }
}
