import { describe, expect, it } from 'vitest';
import type { OrderBook } from '@algo/executor';
import type { Bar } from '@algo/strategy';
import { defaultConfig } from './config.js';
import { runFlatten, runTick } from './loop.js';
import { initCapital, newRuntime, snapshot } from './state.js';
import type { Runtime } from './state.js';

const DAY = 86_400_000;
const D0 = Date.UTC(2026, 11, 10); // "today" 00:00 UTC; last finalized bar is D0 - DAY

const series = (endDayStart: number, n: number, f: (i: number) => number): Bar[] =>
  Array.from({ length: n }, (_, i) => {
    const c = f(i);
    return { time: endDayStart - (n - 1 - i) * DAY, open: c, high: c * 1.01, low: c * 0.99, close: c };
  });

function universe(endDayStart: number, mode: 'bull' | 'crash' = 'bull') {
  const N = 320;
  const bench = series(endDayStart, N, (i) => (mode === 'bull' ? 1e8 * 1.003 ** i : i < 250 ? 1e8 * 1.003 ** i : 1e8 * 1.003 ** 250 * 0.97 ** (i - 250)));
  const eth = series(endDayStart, N, (i) => 4e6 * 1.01 ** i);
  const flat = series(endDayStart, N, () => 1000);
  return new Map<string, Bar[]>([['btc_idr', bench], ['eth_idr', eth], ['flat_idr', flat]]);
}
const liq = new Map([['btc_idr', 5e9], ['eth_idr', 3e9], ['flat_idr', 1e9]]);

const bookFrom = (bars: ReadonlyMap<string, readonly Bar[]>, now: number) => async (s: string): Promise<OrderBook | null> => {
  const b = bars.get(s);
  if (!b) return null;
  const p = b[b.length - 1]!.close;
  return { symbol: s, bids: [[p * 0.999, '1000'], [p * 0.99, '1000']], asks: [[p, '1000'], [p * 1.01, '1000']], at: now };
};

const cfg = () =>
  defaultConfig({
    approved: new Set(['btc_idr', 'eth_idr', 'flat_idr']),
    markets: new Map([['btc_idr', { stepSize: '0.00000001', minNotional: '10000' }], ['eth_idr', { stepSize: '0.0001', minNotional: '10000' }], ['flat_idr', { stepSize: '0.01', minNotional: '10000' }]]),
  });

function fresh(now: number): Runtime {
  const rt = newRuntime(cfg(), () => now, null);
  initCapital(rt, '10000000', now);
  return rt;
}

describe('paper loop', () => {
  it('bull day: buys the strongest alt within risk limits, reconciles, and is idempotent per bar', async () => {
    const now = D0 + 3_600_000;
    let t = now;
    const rt = newRuntime(cfg(), () => t, null);
    initCapital(rt, '10000000', now);
    const bars = universe(D0 - DAY);
    const inp = { now, bars, liquidity: liq, fetchBook: bookFrom(bars, now) };
    const r = await runTick(rt, cfg(), inp);
    expect(r.tradeable).toBe(true);
    const buy = r.actions.find((a) => a.action === 'buy');
    expect(buy?.symbol).toBe('eth_idr');
    expect(r.positions.map((p) => p.symbol)).toEqual(['eth_idr']);
    expect(r.positions[0]?.stop).not.toBeNull();
    expect(r.reconciled).toBe(true);
    expect(Number(r.reserveRatio)).toBeGreaterThanOrEqual(0.3);
    expect(Number(r.cryptoAllocation)).toBeLessThanOrEqual(0.7);
    // exposure is what the spec's 0.25%-risk sizing allows: small, not V2's backtest exposure
    expect(Number(r.positions[0]?.valueIdr)).toBeLessThan(10_000_000 * 0.2);
    t = now + 60_000;
    const again = await runTick(rt, cfg(), { ...inp, now: t });
    expect(again.skipped).toBe('already_ran_for_bar');
    expect(again.reconciled).toBe(true);
    expect(rt.ledger.state().positions.size).toBe(1);
    expect(rt.reports.length).toBe(1);
  });

  it('next bar, still bull: holds (no churn, no duplicate buy)', async () => {
    let t = D0 + 3_600_000;
    const rt = newRuntime(cfg(), () => t, null);
    initCapital(rt, '10000000', t);
    let bars = universe(D0 - DAY);
    await runTick(rt, cfg(), { now: t, bars, liquidity: liq, fetchBook: bookFrom(bars, t) });
    const qty1 = rt.ledger.state().positions.get('eth_idr')?.qty.toString();
    t += DAY;
    bars = universe(D0);
    const r = await runTick(rt, cfg(), { now: t, bars, liquidity: liq, fetchBook: bookFrom(bars, t) });
    expect(r.actions.filter((a) => a.action === 'sell')).toEqual([]);
    expect(rt.ledger.state().positions.get('eth_idr')?.qty.toString()).toBe(qty1);
    expect(r.reconciled).toBe(true);
  });

  it('regime turns off: sells everything back to cash', async () => {
    let t = D0 + 3_600_000;
    const rt = newRuntime(cfg(), () => t, null);
    initCapital(rt, '10000000', t);
    let bars = universe(D0 - DAY);
    await runTick(rt, cfg(), { now: t, bars, liquidity: liq, fetchBook: bookFrom(bars, t) });
    expect(rt.ledger.state().positions.size).toBe(1);
    t += DAY;
    bars = universe(D0, 'crash');
    const r = await runTick(rt, cfg(), { now: t, bars, liquidity: liq, fetchBook: bookFrom(bars, t) });
    expect(r.tradeable).toBe(false);
    expect(r.actions.some((a) => a.action === 'sell' && a.reason === 'regime_off')).toBe(true);
    expect(rt.ledger.state().positions.size).toBe(0);
    expect(r.reconciled).toBe(true);
  });

  it('stop breach exits even while the regime is still bullish', async () => {
    let t = D0 + 3_600_000;
    const rt = newRuntime(cfg(), () => t, null);
    initCapital(rt, '10000000', t);
    let bars = universe(D0 - DAY);
    await runTick(rt, cfg(), { now: t, bars, liquidity: liq, fetchBook: bookFrom(bars, t) });
    t += DAY;
    bars = universe(D0);
    const eth = bars.get('eth_idr')!;
    const last = eth[eth.length - 1]!;
    eth[eth.length - 1] = { ...last, low: last.low * 0.5 }; // wicks far below the stop
    const r = await runTick(rt, cfg(), { now: t, bars, liquidity: liq, fetchBook: bookFrom(bars, t) });
    const sell = r.actions.find((a) => a.action === 'sell' && a.reason === 'stop_breached');
    expect(sell?.status).toBe('filled');
    // V2 rules (and the backtest) allow re-entry on the same bar if the name still ranks #1: a fresh stop is set
    expect(r.reconciled).toBe(true);
  });

  it('fails closed on drift: no new buys while ledger and exchange disagree, with a clear warning', async () => {
    const now = D0 + 3_600_000;
    const rt = fresh(now);
    rt.venue.tamperIdr('-1234'); // exchange side lost cash the ledger does not know about
    const bars = universe(D0 - DAY);
    const r = await runTick(rt, cfg(), { now, bars, liquidity: liq, fetchBook: bookFrom(bars, now) });
    expect(r.actions.some((a) => a.action === 'buy')).toBe(false);
    expect(r.reconciled).toBe(false);
    expect(r.warnings.join(' ')).toMatch(/not reconciled|reconcile/);
    expect(rt.ledger.state().positions.size).toBe(0);
  });

  it('skips on stale bars and when books are missing (no orders, no crash)', async () => {
    const now = D0 + 3_600_000;
    const rt = fresh(now);
    const old = universe(D0 - 10 * DAY);
    const r = await runTick(rt, cfg(), { now, bars: old, liquidity: liq, fetchBook: bookFrom(old, now) });
    expect(r.skipped).toBe('stale_bars');
    const bars = universe(D0 - DAY);
    const r2 = await runTick(rt, cfg(), { now, bars, liquidity: liq, fetchBook: async () => null });
    expect(r2.actions.some((a) => a.action === 'buy')).toBe(false);
    expect(r2.warnings.some((w) => w.includes('no order book'))).toBe(true);
  });

  it('state survives JSON round-trip: same equity, no duplicate orders after restart', async () => {
    let t = D0 + 3_600_000;
    const rt = newRuntime(cfg(), () => t, null);
    initCapital(rt, '10000000', t);
    const bars = universe(D0 - DAY);
    const r1 = await runTick(rt, cfg(), { now: t, bars, liquidity: liq, fetchBook: bookFrom(bars, t) });
    const json = JSON.stringify(snapshot(rt));
    const rt2 = newRuntime(cfg(), () => t, JSON.parse(json));
    const r2 = await runTick(rt2, cfg(), { now: t + 1000, bars, liquidity: liq, fetchBook: bookFrom(bars, t) });
    expect(r2.skipped).toBe('already_ran_for_bar');
    expect(r2.equityIdr).toBe(r1.equityIdr);
    expect(rt2.ledger.state().positions.get('eth_idr')?.qty.toString()).toBe(rt.ledger.state().positions.get('eth_idr')?.qty.toString());
    // next day on the restored runtime still reconciles clean
    t += DAY;
    const bars2 = universe(D0);
    const r3 = await runTick(rt2, cfg(), { now: t, bars: bars2, liquidity: liq, fetchBook: bookFrom(bars2, t) });
    expect(r3.reconciled).toBe(true);
  });

  it('operator pause blocks new entries (HALTED) but the signal is still reported', async () => {
    const now = D0 + 3_600_000;
    const rt = newRuntime(cfg(), () => now, null);
    initCapital(rt, '10000000', now);
    const bars = universe(D0 - DAY);
    const r = await runTick(rt, cfg(), { now, bars, liquidity: liq, fetchBook: bookFrom(bars, now), paused: true });
    expect(r.paused).toBe(true);
    expect(r.positions).toEqual([]);
    expect(r.actions.some((a) => a.action === 'buy')).toBe(false);
    expect(r.actions.some((a) => a.action === 'buy_rejected' && a.reason.includes('HALTED'))).toBe(true);
  });

  it('operator flatten sells every position, pauses, and a repeated request does not double-sell', async () => {
    const now = D0 + 3_600_000;
    const rt = newRuntime(cfg(), () => now, null);
    initCapital(rt, '10000000', now);
    const bars = universe(D0 - DAY);
    const fetchBook = bookFrom(bars, now);
    await runTick(rt, cfg(), { now, bars, liquidity: liq, fetchBook });
    expect(rt.ledger.state().positions.size).toBe(1);
    const r = await runFlatten(rt, cfg(), { now, fetchBook }, 'req1');
    expect(r.actions.some((a) => a.action === 'sell' && a.reason === 'manual_flatten')).toBe(true);
    expect(r.paused).toBe(true);
    rt.venue.tick();
    await rt.coord.sync();
    expect(rt.ledger.state().positions.size).toBe(0);
    const again = await runFlatten(rt, cfg(), { now, fetchBook }, 'req1');
    expect(again.actions.filter((a) => a.action === 'sell')).toHaveLength(0);
  });
});
