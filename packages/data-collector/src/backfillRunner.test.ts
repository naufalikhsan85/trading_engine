import { describe, expect, it } from 'vitest';
import { planStart } from './backfillRunner.js';

const DAY = 86_400_000;

describe('planStart', () => {
  const now = 1_700_000_000_000;

  it('starts at now - days when nothing is stored', () => {
    expect(planStart(undefined, 30, '1h', now)).toBe(now - 30 * DAY);
  });

  it('resumes right after the newest stored bar', () => {
    const latest = now - 2 * DAY;
    expect(planStart({ earliest: now - 40 * DAY, latest }, 30, '1h', now)).toBe(latest + 3_600_000);
  });

  it('never goes further back than the configured window', () => {
    expect(planStart({ earliest: now - 120 * DAY, latest: now - 100 * DAY }, 30, '1d', now)).toBe(now - 30 * DAY);
  });

  it('returns null once the next bar is not yet closed', () => {
    const latest = now - 3_600_000 - 1000; // newest stored bar closed just now
    expect(planStart({ earliest: now - 40 * DAY, latest }, 30, '1h', now)).toBeNull();
  });

  it('refetches from the window start when stored history is shallower than requested', () => {
    const bounds = { earliest: now - 99 * DAY, latest: now - 1 * DAY };
    expect(planStart(bounds, 730, '1d', now)).toBe(now - 730 * DAY);
  });
});
