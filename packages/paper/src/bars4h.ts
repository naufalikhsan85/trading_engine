import type { VoteBar } from '@algo/strategy';

const H4 = 4 * 3_600_000;
const DAY = 86_400_000;

/**
 * Rolling 24h "daily" bars for the 4-hour lane, anchored at the decision time: window k covers
 * [end - (k+1) days, end - k days). Each window needs all six 4h bars, otherwise it is skipped (a gap must never be
 * papered over). The label (`time`) is the window START, so the newest bar is labelled `end - 1 day` and the
 * strategy's "next bar open" is exactly `end`. Same construction the research replay used (2026-12-18).
 * `bars4h` must be finalized 4h bars, ascending; returns ascending, at most `limit` bars.
 */
export function rollingDaily(bars4h: readonly VoteBar[], end: number, limit = 340): VoteBar[] {
  const byT = new Map(bars4h.map((b) => [b.time, b]));
  const out: VoteBar[] = [];
  for (let k = 0; k < limit + 20 && out.length < limit; k++) {
    const start = end - (k + 1) * DAY;
    const w: VoteBar[] = [];
    for (let i = 0; i < 6; i++) {
      const b = byT.get(start + i * H4);
      if (b) w.push(b);
    }
    if (w.length < 6) {
      if (k > 0 && out.length > 0 && start < bars4h[0]!.time) break; // before the first bar: nothing older exists
      continue;
    }
    out.push({
      time: start,
      open: w[0]!.open,
      high: Math.max(...w.map((b) => b.high)),
      low: Math.min(...w.map((b) => b.low)),
      close: w[5]!.close,
      volume: w.reduce((s, b) => s + b.volume, 0),
    });
  }
  return out.reverse();
}
