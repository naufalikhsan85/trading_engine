import { describe, expect, it } from 'vitest';
import { TokenBucket } from './rateLimiter.js';

describe('TokenBucket', () => {
  it('never allows more than the budget over a minute when driven on a fake clock', async () => {
    let now = 0;
    const sleep = async (ms: number) => {
      now += ms;
    };
    const bucket = new TokenBucket(10, 150, () => now, sleep);
    let granted = 0;
    // Hammer for 60 simulated seconds.
    while (now < 60_000) {
      await bucket.take(1);
      if (now < 60_000) granted++;
    }
    // capacity (10) + refill over a minute (150) is the hard ceiling.
    expect(granted).toBeLessThanOrEqual(160);
    expect(granted).toBeGreaterThanOrEqual(150);
  });

  it('reports wait time proportional to the shortfall', () => {
    let now = 0;
    const bucket = new TokenBucket(2, 60, () => now);
    expect(bucket.tryTake(2)).toBe(0);
    expect(bucket.tryTake(1)).toBe(1000);
    now = 1000;
    expect(bucket.tryTake(1)).toBe(0);
  });

  it('blocks everything while paused', () => {
    let now = 0;
    const bucket = new TokenBucket(5, 60, () => now);
    bucket.pause(5000);
    expect(bucket.tryTake(1)).toBe(5000);
    now = 5000;
    expect(bucket.tryTake(1)).toBe(0);
  });

  it('rejects costs larger than the bucket', async () => {
    await expect(new TokenBucket(5, 60).take(6)).rejects.toThrow(/exceeds/);
  });
});
