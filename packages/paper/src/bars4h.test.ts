import { describe, expect, it } from 'vitest';
import type { VoteBar } from '@algo/strategy';
import { rollingDaily } from './bars4h.js';

const H4 = 4 * 3_600_000;
const DAY = 86_400_000;
const t0 = Date.UTC(2026, 0, 1);
const make = (n: number): VoteBar[] => Array.from({ length: n }, (_, i) => ({ time: t0 + i * H4, open: 100 + i, high: 110 + i, low: 90 + i, close: 101 + i, volume: 2 }));

describe('rollingDaily', () => {
  it('aggregates six 4h bars per window and labels by window start', () => {
    const b = make(12); // two full days
    const d = rollingDaily(b, t0 + 2 * DAY);
    expect(d.map((x) => x.time)).toEqual([t0, t0 + DAY]);
    expect(d[1]).toEqual({ time: t0 + DAY, open: 106, high: 121, low: 96, close: 112, volume: 12 });
  });
  it('anchors at the decision time, not at midnight', () => {
    const b = make(14);
    const d = rollingDaily(b, t0 + 2 * DAY + 2 * H4); // 08:00 on day 3
    expect(d[d.length - 1]!.time).toBe(t0 + DAY + 2 * H4);
  });
  it('skips a window with a missing 4h bar instead of filling it', () => {
    const b = make(18).filter((_, i) => i !== 8);
    const d = rollingDaily(b, t0 + 3 * DAY);
    expect(d.map((x) => x.time)).toEqual([t0, t0 + 2 * DAY]);
  });
  it('never uses a bar that has not closed by the decision time', () => {
    const b = make(14);
    const d = rollingDaily(b, t0 + 2 * DAY); // bars 12 and 13 are after the decision time
    expect(d.every((x) => x.time + DAY <= t0 + 2 * DAY)).toBe(true);
  });
  it('caps the result at the limit', () => {
    expect(rollingDaily(make(60), t0 + 10 * DAY, 3)).toHaveLength(3);
  });
});
