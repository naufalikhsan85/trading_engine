import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import type { Candle, FundingRate, SymbolInfo } from '@algo/contracts';
import { perpFor } from './binance/futures.js';
import { EndpointBlockedError } from './http.js';
import { runWideDaily, wideDailyDue, WIDE_DAILY_DEFAULTS } from './wideDaily.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 10, 0, 20);
const log = pino({ level: 'silent' });
const fast = { ...WIDE_DAILY_DEFAULTS, indodaxGapMs: 0, binanceGapMs: 0, fundingGapMs: 0 };

const sym = (exchange: 'binance' | 'indodax', symbol: string, base: string, quote: string, status = 'trading'): SymbolInfo =>
  ({ exchange, symbol, base, quote, status, tickSize: null, stepSize: null, minNotional: null, updatedAt: 0 }) as unknown as SymbolInfo;
const bar = (exchange: 'binance' | 'indodax', symbol: string, openTime: number): Candle =>
  ({ exchange, symbol, interval: '1d', openTime, open: '1', high: '1', low: '1', close: '1', volume: '1', quoteVolume: '1', trades: null, takerBuyVolume: null }) as Candle;

function harness(opts: { indodaxBlockedAfter?: number } = {}) {
  const calls = { indodax: [] as [string, number][], binance: [] as [string, number][], funding: [] as [string, number][] };
  const candles: Candle[] = [];
  const funding: FundingRate[] = [];
  let n = 0;
  const deps = {
    indodax: {
      history: async (s: string, _iv: '1d', from: number, to: number) => {
        calls.indodax.push([s, from]);
        if (opts.indodaxBlockedAfter !== undefined && n++ >= opts.indodaxBlockedAfter) throw new EndpointBlockedError('blocked');
        // two closed bars and the still-forming one
        return [bar('indodax', s, to - 2 * DAY - (to % DAY)), bar('indodax', s, to - DAY - (to % DAY)), bar('indodax', s, to - (to % DAY))];
      },
    },
    binance: {
      klines: async (s: string, _iv: '1d', o: { startTime?: number }) => {
        calls.binance.push([s, o.startTime ?? -1]);
        return [bar('binance', s, NOW - DAY - (NOW % DAY)), bar('binance', s, NOW - (NOW % DAY))];
      },
    },
    futures: {
      perpetuals: async () => new Set(['ETHUSDT', '1000PEPEUSDT', 'ABCUSDT']),
      fundingRates: async (s: string, start: number): Promise<FundingRate[]> => {
        calls.funding.push([s, start]);
        return [{ exchange: 'binance_usdm', symbol: s, ts: start + 1000, rate: '0.0001' }];
      },
    },
    sink: { candle: (c: Candle) => void candles.push(c), funding: (r: FundingRate) => void funding.push(r) },
    log,
    shouldStop: () => false,
    now: () => NOW,
  };
  return { deps, calls, candles, funding };
}

const universe = {
  indodax: [sym('indodax', 'eth_idr', 'eth', 'idr'), sym('indodax', 'pepe_idr', 'pepe', 'idr'), sym('indodax', 'abc_idr', 'abc', 'idr'), sym('indodax', 'old_idr', 'old', 'idr', 'delisted')],
  binance: [sym('binance', 'ETHUSDT', 'ETH', 'USDT'), sym('binance', 'PEPEUSDT', 'PEPE', 'USDT'), sym('binance', 'XYZUSDT', 'XYZ', 'USDT')],
};

describe('wide daily job', () => {
  it('fetches every trading IDR pair, Binance volume for coins on both venues, and funding of the matching perp', async () => {
    const h = harness();
    const r = await runWideDaily(h.deps, universe, new Map(), new Map(), fast);
    expect(h.calls.indodax.map((c) => c[0])).toEqual(['abc_idr', 'eth_idr', 'pepe_idr']);
    expect(h.calls.indodax[0]![1]).toBe(Date.UTC(2026, 11, 10) - 400 * DAY + 20 * 60_000);
    expect(h.calls.binance.map((c) => c[0]).sort()).toEqual(['ETHUSDT', 'PEPEUSDT']);
    // abc has no Binance spot market but a perp: its funding is still collected
    expect(h.calls.funding.map((c) => c[0]).sort()).toEqual(['1000PEPEUSDT', 'ABCUSDT', 'ETHUSDT']);
    // the still-forming bars are never written
    expect(h.candles.every((c) => c.openTime + DAY <= NOW)).toBe(true);
    expect(r).toMatchObject({ indodaxPairs: 3, indodaxBars: 6, binanceSymbols: 2, binanceBars: 2, perps: 3, fundingRows: 3, errors: 0 });
  });

  it('is incremental: up-to-date series are skipped and funding resumes after the newest event', async () => {
    const h = harness();
    const yday = Date.UTC(2026, 11, 9);
    const bounds = new Map([
      ['indodax:eth_idr:1d', { earliest: yday - 500 * DAY, latest: yday }],
      ['binance:ETHUSDT:1d', { earliest: yday - 200 * DAY, latest: yday }],
    ]);
    const last = NOW - 5 * 3_600_000;
    await runWideDaily(h.deps, universe, bounds, new Map([['ETHUSDT', last]]), fast);
    expect(h.calls.indodax.map((c) => c[0])).toEqual(['abc_idr', 'pepe_idr']);
    expect(h.calls.binance.map((c) => c[0])).toEqual(['PEPEUSDT']);
    expect(h.calls.funding.find((c) => c[0] === 'ETHUSDT')![1]).toBe(last + 1);
  });

  it('stops asking Indodax after a 403 (never works around a block)', async () => {
    const h = harness({ indodaxBlockedAfter: 1 });
    const r = await runWideDaily(h.deps, universe, new Map(), new Map(), fast);
    expect(h.calls.indodax).toHaveLength(2);
    expect(r.blocked).toEqual(['indodax']);
  });

  it('maps a base to the plain or 1000x perpetual', () => {
    const perps = new Set(['ETHUSDT', '1000PEPEUSDT', '1000000MOGUSDT']);
    expect(perpFor('eth', perps)).toBe('ETHUSDT');
    expect(perpFor('PEPE', perps)).toBe('1000PEPEUSDT');
    expect(perpFor('mog', perps)).toBe('1000000MOGUSDT');
    expect(perpFor('abc', perps)).toBeNull();
  });

  it('runs once per UTC day after the configured minute', () => {
    const day = Math.floor(NOW / DAY);
    expect(wideDailyDue(Date.UTC(2026, 11, 10, 0, 5), null, 10)).toBe(false);
    expect(wideDailyDue(NOW, null, 10)).toBe(true);
    expect(wideDailyDue(NOW, day, 10)).toBe(false);
    expect(wideDailyDue(NOW, day - 1, 10)).toBe(true);
  });
});
