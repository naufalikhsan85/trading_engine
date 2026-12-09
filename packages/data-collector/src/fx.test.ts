import { describe, expect, it, vi } from 'vitest';
import { pino } from 'pino';
import { Health } from './health.js';
import { ForexPoller, indodaxUsdtIdrRate, parseErApi, parseFrankfurter } from './fx.js';
import type { MarketDataSink } from './sink.js';

const log = pino({ level: 'silent' });
const sinkWith = () => ({ fx: vi.fn() }) as unknown as MarketDataSink & { fx: ReturnType<typeof vi.fn> };
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const bad = { ok: false, status: 503, json: async () => ({}) };

describe('forex parsing', () => {
  it('reads IDR from both feeds and rejects junk', () => {
    expect(parseFrankfurter({ rates: { IDR: 18398 } })).toBe(18398);
    expect(parseFrankfurter({ rates: {} })).toBeNull();
    expect(parseErApi({ result: 'success', rates: { IDR: 16000.5 } })).toBe(16000.5);
    expect(parseErApi({ result: 'error', rates: { IDR: 1 } })).toBeNull();
  });

  it('uses the bid/ask mid for the executable Indodax rate, last as fallback', () => {
    expect(indodaxUsdtIdrRate({ bid: '18415', ask: '18416', last: '18415' }, 1)).toEqual({ source: 'indodax:usdt_idr', pair: 'USDT_IDR', ts: 1, rate: '18415.5' });
    expect(indodaxUsdtIdrRate({ bid: null, ask: null, last: '18400' }, 1)?.rate).toBe('18400');
    expect(indodaxUsdtIdrRate({ bid: null, ask: null, last: '0' }, 1)).toBeNull();
  });
});

describe('ForexPoller', () => {
  it('falls back to the second source when the first fails', async () => {
    const sink = sinkWith();
    const fetchFn = vi.fn(async (url: string) => (url.includes('frankfurter') ? bad : ok({ result: 'success', rates: { IDR: 16500 } })));
    const p = new ForexPoller(sink, new Health(), log, 1000, fetchFn);
    const fx = await p.poll(1000);
    expect(fx).toMatchObject({ source: 'forex:er-api', pair: 'USD_IDR', rate: '16500' });
    expect(sink.fx).toHaveBeenCalledTimes(1);
  });

  it('writes on change or hourly, not on every poll', async () => {
    const sink = sinkWith();
    let rate = 18398;
    const fetchFn = vi.fn(async () => ok({ rates: { IDR: rate } }));
    const p = new ForexPoller(sink, new Health(), log, 1000, fetchFn);
    await p.poll(0);
    await p.poll(60_000); // same rate, within the hour
    expect(sink.fx).toHaveBeenCalledTimes(1);
    rate = 18410;
    await p.poll(120_000); // changed
    expect(sink.fx).toHaveBeenCalledTimes(2);
    await p.poll(120_000 + 3_600_001); // same rate but an hour later
    expect(sink.fx).toHaveBeenCalledTimes(3);
  });

  it('reports nothing and counts an error when every source fails', async () => {
    const sink = sinkWith();
    const health = new Health();
    const p = new ForexPoller(sink, health, log, 1000, vi.fn(async () => bad));
    expect(await p.poll(0)).toBeNull();
    expect(sink.fx).not.toHaveBeenCalled();
    expect(health.snapshot().sources.forex?.errors).toBe(2);
  });
});
