import { describe, expect, it, vi } from 'vitest';
import type { Candle } from '@algo/contracts';
import { EndpointBlockedError } from './http.js';
import { runWide4h, wide4hDue } from './wide4h.js';

const H4 = 4 * 3600_000;
const NOW = Date.UTC(2026, 11, 18, 8, 6);
const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never;
const bar = (symbol: string, t: number): Candle => ({ exchange: 'indodax', symbol, interval: '4h', openTime: t, open: '1', high: '1', low: '1', close: '1', volume: '1' }) as Candle;

describe('wide4hDue', () => {
  it('fires once per 4h slot, after the grace minutes', () => {
    expect(wide4hDue(Date.UTC(2026, 11, 18, 8, 3), null, 5)).toBe(false);
    expect(wide4hDue(NOW, null, 5)).toBe(true);
    expect(wide4hDue(NOW, Math.floor(NOW / H4), 5)).toBe(false);
    expect(wide4hDue(NOW + H4, Math.floor(NOW / H4), 5)).toBe(true); // next slot, 12:06
  });
});

describe('runWide4h', () => {
  it('stores only closed bars and walks first-time history in windows', async () => {
    const calls: number[] = [];
    const stored: Candle[] = [];
    const deps = {
      indodax: { history: async (s: string, _i: '4h', from: number) => { calls.push(from); return [bar(s, from), bar(s, NOW - (NOW % H4))]; } },
      sink: { candle: (c: Candle) => stored.push(c) },
      log,
      shouldStop: () => false,
      now: () => NOW,
    };
    const r = await runWide4h(deps, ['btc_idr'], new Map(), { days: 400, windowBars: 1000, gapMs: 0 });
    expect(calls.length).toBeGreaterThan(1);
    expect(stored.every((c) => c.openTime + H4 <= NOW)).toBe(true); // the open bar (08:00) is never stored
    expect(r.pairs).toBe(1);
  });
  it('stops the whole pass after a 403', async () => {
    const seen: string[] = [];
    const deps = {
      indodax: { history: async (s: string) => { seen.push(s); throw new EndpointBlockedError('403'); } },
      sink: { candle: () => {} },
      log,
      shouldStop: () => false,
      now: () => NOW,
    };
    const r = await runWide4h(deps, ['a_idr', 'b_idr', 'c_idr'], new Map(), { days: 10, windowBars: 1000, gapMs: 0 });
    expect(seen).toEqual(['a_idr']);
    expect(r.blocked).toBe(true);
  });
  it('skips series that are already complete', async () => {
    const latest = NOW - (NOW % H4) - H4;
    const deps = { indodax: { history: vi.fn(async () => []) }, sink: { candle: () => {} }, log, shouldStop: () => false, now: () => NOW };
    await runWide4h(deps, ['btc_idr'], new Map([['indodax:btc_idr:4h', { earliest: NOW - 400 * 86_400_000, latest }]]), { days: 400, windowBars: 1000, gapMs: 0 });
    expect(deps.indodax.history).not.toHaveBeenCalled();
  });
});
