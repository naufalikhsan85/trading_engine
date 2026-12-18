import { describe, expect, it } from 'vitest';
import type { OrderBook } from '@algo/executor';
import type { VoteBar } from '@algo/strategy';
import { voteConfig } from './config.js';
import { runVoteTick } from './voteLoop.js';
import { initCapital, newRuntime, snapshot } from './state.js';

const DAY = 86_400_000;
const D0 = Date.UTC(2026, 11, 10); // "today" 00:00 UTC; last finalized bar is D0 - DAY
const N = 320;

const series = (endDayStart: number, f: (i: number) => number, vol: number): VoteBar[] =>
  Array.from({ length: N }, (_, i) => {
    const c = f(i);
    return { time: endDayStart - (N - 1 - i) * DAY, open: c, high: c * 1.01, low: c * 0.99, close: c, volume: vol };
  });

/** BTC trending up; three strong alts of different liquidity; one weak; `dump` makes alt "aaa" fall 30% on the last bars. */
function market(endDayStart: number, opts: { btc?: 'bull' | 'bear'; dump?: boolean } = {}) {
  const btc = (i: number) => (opts.btc === 'bear' ? 1e9 * 0.998 ** i : 1e9 * 1.003 ** i);
  const shift = (endDayStart - (D0 - DAY)) / DAY; // later end = more bars of the same path
  const aaa = (i: number) => {
    const k = i + shift;
    return opts.dump && i >= N - 3 ? 1e4 * 1.01 ** (N - 4 + shift) * 0.88 ** (i - (N - 4)) : 1e4 * 1.01 ** k;
  };
  return new Map<string, VoteBar[]>([
    ['btc_idr', series(endDayStart, (i) => btc(i + shift), 50)],
    ['aaa_idr', series(endDayStart, aaa, 5e6)],
    ['bbb_idr', series(endDayStart, (i) => 2e3 * 1.012 ** (i + shift), 2e7)],
    ['ccc_idr', series(endDayStart, (i) => 500 * 1.008 ** (i + shift), 1e7)],
    ['weak_idr', series(endDayStart, (i) => 800 * 0.995 ** (i + shift), 9e8)],
  ]);
}
const SYMS = ['btc_idr', 'aaa_idr', 'bbb_idr', 'ccc_idr', 'weak_idr'];

const bookFrom = (bars: ReadonlyMap<string, readonly VoteBar[]>, now: number) => async (s: string): Promise<OrderBook | null> => {
  const b = bars.get(s);
  if (!b) return null;
  const p = b[b.length - 1]!.close;
  return { symbol: s, bids: [[p * 0.999, '1e12'], [p * 0.99, '1e12']], asks: [[p, '1e12'], [p * 1.01, '1e12']], at: now };
};

const cfg = () =>
  voteConfig({
    approved: new Set(SYMS),
    markets: new Map(SYMS.map((s) => [s, { stepSize: '0.0001', minNotional: '10000' }])),
  });

const windowStart = (end: number) => end - (N - 1) * DAY;

describe('momentum-vote paper lane', () => {
  it('bull day: buys the strong pairs in liquidity order, ATR-parity sized, stops recorded with the entry bar', async () => {
    const now = D0 + 3_600_000;
    const rt = newRuntime(cfg(), () => now, null);
    initCapital(rt, '10000000', now);
    const bars = market(D0 - DAY);
    const r = await runVoteTick(rt, cfg(), {}, { now, bars, windowStart: windowStart(D0 - DAY), fetchBook: bookFrom(bars, now) });
    expect(r.tradeable).toBe(true);
    const buys = r.actions.filter((a) => a.action === 'buy').map((a) => a.symbol);
    // turnover order (close x volume): bbb 1.8e12, aaa 1.2e12, weak 1.4e11 (no votes), btc 1.3e11, ccc 6e10
    expect(r.vote?.universe.map((u) => u.symbol)).toEqual(['bbb_idr', 'aaa_idr', 'weak_idr', 'btc_idr', 'ccc_idr']);
    expect(buys).toEqual(['bbb_idr', 'aaa_idr', 'btc_idr', 'ccc_idr']);
    expect(r.reconciled).toBe(true);
    for (const p of r.positions) expect(Number(p.valueIdr)).toBeLessThanOrEqual(10_000_000 * 0.05 + 1);
    expect(Number(r.reserveRatio)).toBeGreaterThanOrEqual(0.3);
    expect(rt.stops.get('aaa_idr')?.split('|')[1]).toBe(String(D0));
    expect(r.vote?.universe.find((u) => u.symbol === 'weak_idr')?.votes).toBeLessThan(3);
    const again = await runVoteTick(rt, cfg(), {}, { now: now + 60_000, bars, windowStart: windowStart(D0 - DAY), fetchBook: bookFrom(bars, now) });
    expect(again.skipped).toBe('already_ran_for_bar');
  });

  it('next days: holds winners, then exits the pair whose close falls through the 3-ATR trailing stop', async () => {
    let t = D0 + 3_600_000;
    const rt = newRuntime(cfg(), () => t, null);
    initCapital(rt, '10000000', t);
    let bars = market(D0 - DAY);
    await runVoteTick(rt, cfg(), {}, { now: t, bars, windowStart: windowStart(D0 - DAY), fetchBook: bookFrom(bars, t) });
    expect(rt.ledger.state().positions.has('aaa_idr')).toBe(true);
    t += DAY;
    bars = market(D0);
    const hold = await runVoteTick(rt, cfg(), {}, { now: t, bars, windowStart: windowStart(D0), fetchBook: bookFrom(bars, t) });
    expect(hold.actions.filter((a) => a.action === 'sell')).toEqual([]);
    // the trailing stop has moved up from the initial level
    t += 3 * DAY;
    bars = market(D0 + 3 * DAY, { dump: true });
    const r = await runVoteTick(rt, cfg(), {}, { now: t, bars, windowStart: windowStart(D0 + 3 * DAY), fetchBook: bookFrom(bars, t) });
    const sell = r.actions.find((a) => a.action === 'sell');
    expect(sell).toMatchObject({ symbol: 'aaa_idr', reason: 'trail_stop', status: 'filled' });
    expect(rt.ledger.state().positions.has('aaa_idr')).toBe(false);
    expect(rt.ledger.state().positions.has('bbb_idr')).toBe(true);
    expect(r.reconciled).toBe(true);
  });

  it('BTC below its averages: no entries, and held positions are NOT sold just because the regime turned', async () => {
    let t = D0 + 3_600_000;
    const rt = newRuntime(cfg(), () => t, null);
    initCapital(rt, '10000000', t);
    let bars = market(D0 - DAY);
    await runVoteTick(rt, cfg(), {}, { now: t, bars, windowStart: windowStart(D0 - DAY), fetchBook: bookFrom(bars, t) });
    const n = rt.ledger.state().positions.size;
    t += DAY;
    bars = market(D0, { btc: 'bear' });
    bars.delete('btc_idr');
    bars.set('btc_idr', market(D0, { btc: 'bear' }).get('btc_idr')!);
    const r = await runVoteTick(rt, cfg(), {}, { now: t, bars, windowStart: windowStart(D0), fetchBook: bookFrom(bars, t) });
    expect(r.tradeable).toBe(false);
    expect(r.actions.filter((a) => a.action === 'buy')).toEqual([]);
    // btc itself may hit its trail in a bear path; the alts are kept
    expect(rt.ledger.state().positions.size).toBeGreaterThanOrEqual(n - 1);
    expect(r.actions.filter((a) => a.action === 'sell' && a.symbol !== 'btc_idr')).toEqual([]);
  });

  it('pause blocks entries (HALTED) and fails closed on ledger drift', async () => {
    const now = D0 + 3_600_000;
    const rt = newRuntime(cfg(), () => now, null);
    initCapital(rt, '10000000', now);
    const bars = market(D0 - DAY);
    const r = await runVoteTick(rt, cfg(), {}, { now, bars, windowStart: windowStart(D0 - DAY), fetchBook: bookFrom(bars, now), paused: true });
    expect(r.actions.some((a) => a.action === 'buy')).toBe(false);
    expect(r.actions.some((a) => a.action === 'buy_rejected' && a.reason.includes('HALTED'))).toBe(true);

    const rt2 = newRuntime(cfg(), () => now, null);
    initCapital(rt2, '10000000', now);
    rt2.venue.tamperIdr('-1234');
    const r2 = await runVoteTick(rt2, cfg(), {}, { now, bars, windowStart: windowStart(D0 - DAY), fetchBook: bookFrom(bars, now) });
    expect(r2.actions.some((a) => a.action === 'buy')).toBe(false);
    expect(r2.reconciled).toBe(false);
  });

  it('state survives a JSON round-trip with its trailing stops and entry bars', async () => {
    let t = D0 + 3_600_000;
    const rt = newRuntime(cfg(), () => t, null);
    initCapital(rt, '10000000', t);
    const bars = market(D0 - DAY);
    await runVoteTick(rt, cfg(), {}, { now: t, bars, windowStart: windowStart(D0 - DAY), fetchBook: bookFrom(bars, t) });
    const rt2 = newRuntime(cfg(), () => t, JSON.parse(JSON.stringify(snapshot(rt))));
    expect([...rt2.stops]).toEqual([...rt.stops]);
    t += DAY;
    const bars2 = market(D0);
    const r = await runVoteTick(rt2, cfg(), {}, { now: t, bars: bars2, windowStart: windowStart(D0), fetchBook: bookFrom(bars2, t) });
    expect(r.reconciled).toBe(true);
    expect(r.warnings.filter((w) => w.includes('no entry record'))).toEqual([]);
    expect(Number(rt2.stops.get('bbb_idr')!.split('|')[0])).toBeGreaterThan(0);
  });

  it('a lane that decides several times a day stamps its order ids with the decision slot, not just the date', async () => {
    const now = D0 + 3_600_000;
    const rt = newRuntime(cfg(), () => now, null);
    initCapital(rt, '10000000', now);
    const bars = market(D0 - DAY);
    const r = await runVoteTick(rt, cfg(), {}, { now, bars, windowStart: windowStart(D0 - DAY), fetchBook: bookFrom(bars, now), idStamp: '2026-12-10T00', strategyId: 'vote4h-momentum-paper' });
    const buy = r.actions.find((a) => a.action === 'buy');
    expect(buy?.cid).toContain('vote-2026-12-10T00-');
    const journal = rt.coord.exportJournal();
    expect(journal.length).toBeGreaterThan(0);
    expect(journal.every((j) => j.intent.strategyId === 'vote4h-momentum-paper')).toBe(true);
  });
});
