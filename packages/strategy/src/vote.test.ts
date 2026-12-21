import { describe, expect, it } from 'vitest';
import { VOTE_DEFAULTS, decideVote, dayNumber, emaArr, rmaArr, seriesProblem, smaArr, voteIndicators, type VoteBar } from './vote.js';

const DAY = 86_400_000;
const END = Date.UTC(2026, 11, 9); // last finalized bar

const bars = (n: number, f: (i: number) => number, vol = 1000, end = END): VoteBar[] =>
  Array.from({ length: n }, (_, i) => {
    const c = f(i);
    return { time: end - (n - 1 - i) * DAY, open: c, high: c * 1.01, low: c * 0.99, close: c, volume: vol };
  });

const up = (r: number) => (i: number) => 100 * r ** i;

describe('vote indicators', () => {
  it('sma / ema / rma follow the research definitions (EMA seeded with the SMA of the first n values)', () => {
    expect(smaArr([1, 2, 3, 4], 2).slice(1)).toEqual([1.5, 2.5, 3.5]);
    const e = emaArr([1, 2, 3, 4, 5], 3);
    expect(e[1]).toBeNaN();
    expect(e[2]).toBe(2);
    expect(e[3]).toBeCloseTo(4 * 0.5 + 2 * 0.5);
    const r = rmaArr([NaN, 2, 2, 2, 5], 3);
    expect(r[3]).toBe(2);
    expect(r[4]).toBeCloseTo(5 / 3 + 2 * (2 / 3));
  });

  it('a steady uptrend scores every momentum vote on its last bar', () => {
    const s = voteIndicators(bars(120, up(1.02)));
    // RSI 100, breakout, >SMA20, MACD>signal (accelerating EMA gap), >BB upper, mom12 all true for a smooth exponential.
    expect(s.votes[119]).toBeGreaterThanOrEqual(5);
    expect(s.atr[119]).toBeGreaterThan(0);
    let t = 0;
    for (let k = 90; k <= 119; k++) t += 100 * 1.02 ** k * 1000;
    expect(s.turnover[119]).toBeCloseTo(t / 30, 6);
  });

  it('a downtrend scores at most the MACD vote (a decaying exponential has a rising MACD)', () => {
    const s = voteIndicators(bars(120, up(0.99)));
    expect(s.votes[119]).toBeLessThanOrEqual(1);
  });

  it('flags data errors and stale series like the research loader', () => {
    expect(seriesProblem(bars(50, (i) => (i === 30 ? 5000 : 100 + i)))).toBe('price_jump');
    expect(seriesProblem(bars(50, (i) => (i < 30 ? 100 : 100 + i)))).toBe('stale_prices');
    expect(seriesProblem(bars(50, (i) => 100 + i))).toBeNull();
  });
});

function market(btc: (i: number) => number, alts: Record<string, { f: (i: number) => number; vol: number; n?: number }>) {
  const m = new Map<string, VoteBar[]>([['btc_idr', bars(300, btc, 10)]]);
  for (const [s, a] of Object.entries(alts)) m.set(s, bars(a.n ?? 300, a.f, a.vol));
  return m;
}
const windowStart = END - 299 * DAY;
// BTC/IDR is itself a tradeable pair (as in the research); most tests look at the alts only.
const alts = (xs: string[]) => xs.filter((s) => s !== 'btc_idr');

describe('decideVote', () => {
  it('stays in cash when BTC is below its SMA50/SMA200', () => {
    const d = decideVote({ bars: market(up(0.998), { aaa_idr: { f: up(1.02), vol: 1e6 } }), benchmark: 'btc_idr', windowStart, held: new Map() });
    expect(d.regime).toBe(false);
    expect(d.tradeable).toBe(false);
    expect(d.entries).toEqual([]);
    expect(d.universe.map((r) => r.symbol)).toContain('aaa_idr');
  });

  it('enters strong pairs in liquidity order, sized by ATR, skipping held and weak pairs', () => {
    const d = decideVote(
      {
        bars: market(up(1.003), {
          big_idr: { f: up(1.01), vol: 1e7 },
          mid_idr: { f: up(1.012), vol: 1e6 },
          weak_idr: { f: up(0.99), vol: 5e7 },
          held_idr: { f: up(1.01), vol: 2e7 },
        }),
        benchmark: 'btc_idr',
        windowStart,
        held: new Map([['held_idr', { entryBarTime: END - 5 * DAY }]]),
      },
      { minVotes: 3 },
    );
    expect(d.tradeable).toBe(true);
    expect(alts(d.entries.map((e) => e.symbol))).toEqual(['big_idr', 'mid_idr']);
    for (const e of d.entries) {
      expect(e.targetFrac).toBeCloseTo(Math.min(0.003 / ((2 * e.atr) / e.close), 0.05));
      expect(e.stop).toBeCloseTo(e.close - 3 * e.atr);
    }
  });

  it('dip lane: pullbackMin skips a coin at its 60-day high and takes one that pulled back, default is off', () => {
    // pull: rises, then dips ~8% in the last 3 bars but keeps >=3 votes on the long-term uptrend; peak: at its high.
    const pull = (i: number) => (i < 297 ? 100 * 1.01 ** i : 100 * 1.01 ** 296 * 0.973 ** (i - 296));
    const inp = { bars: market(up(1.003), { peak_idr: { f: up(1.01), vol: 1e7 }, pull_idr: { f: pull, vol: 1e6 } }), benchmark: 'btc_idr', windowStart, held: new Map() };
    const off = decideVote(inp, { minVotes: 0 });
    const on = decideVote(inp, { minVotes: 0, pullbackMin: 0.05 });
    const rows = new Map(on.universe.map((r) => [r.symbol, r]));
    expect(rows.get('peak_idr')!.fromHigh60).toBeCloseTo(0);
    expect(rows.get('pull_idr')!.fromHigh60).toBeLessThan(-0.05);
    expect(off.entries.map((e) => e.symbol)).toContain('peak_idr');
    expect(on.entries.map((e) => e.symbol)).not.toContain('peak_idr');
    expect(on.entries.map((e) => e.symbol)).toContain('pull_idr');
  });
  it('ranks only the topN by turnover for entries and needs enough history', () => {
    const alts: Record<string, { f: (i: number) => number; vol: number; n?: number }> = {};
    for (let k = 0; k < 12; k++) alts[`a${k}_idr`] = { f: up(1.01), vol: 1e6 * (12 - k) };
    alts.young_idr = { f: up(1.01), vol: 1e12, n: 40 };
    const d = decideVote({ bars: market(up(1.003), alts), benchmark: 'btc_idr', windowStart, held: new Map() }, { topN: 10 });
    expect(d.universe.map((r) => r.symbol)).not.toContain('young_idr');
    expect(d.entries.map((e) => e.symbol)).toEqual(Array.from({ length: 10 }, (_, k) => `a${k}_idr`));
  });

  it('trims a series listed inside the window (listing mania) before using it', () => {
    // 95 bars, listed inside the window: 30 dropped -> 65 bars, still >= 61, so it ranks.
    const d = decideVote({ bars: market(up(1.003), { new_idr: { f: up(1.01), vol: 1e6, n: 95 } }), benchmark: 'btc_idr', windowStart, held: new Map() });
    expect(alts(d.universe.map((r) => r.symbol))).toEqual(['new_idr']);
    const d2 = decideVote({ bars: market(up(1.003), { new_idr: { f: up(1.01), vol: 1e6, n: 85 } }), benchmark: 'btc_idr', windowStart, held: new Map() });
    expect(alts(d2.universe.map((r) => r.symbol))).toEqual([]);
  });

  it('skips the top tercile of funding and of volume surge within the liquid universe', () => {
    const alts: Record<string, { f: (i: number) => number; vol: number }> = {};
    const names = Array.from({ length: 9 }, (_, k) => `p${k}_idr`);
    names.forEach((s, k) => (alts[s] = { f: up(1.01), vol: 1e6 * (10 - k) }));
    const k0 = dayNumber(END);
    const funding = new Map(names.map((s, k) => [s, new Map(Array.from({ length: 20 }, (_, d) => [k0 - d, k * 0.0001]))]));
    // surge: p0 and p1 have a 7-day volume spike
    const quoteVolume = new Map(
      names.map((s, k) => [s, new Map(Array.from({ length: 100 }, (_, d) => [k0 - d, k <= 1 && d < 7 ? 10 : 1]))]),
    );
    const d = decideVote({ bars: market(up(1.003), alts), benchmark: 'btc_idr', windowStart, held: new Map(), funding, quoteVolume });
    const crowded = d.universe.filter((r) => r.crowded).map((r) => r.symbol);
    expect(crowded).toEqual(['p6_idr', 'p7_idr', 'p8_idr']);
    const surging = d.universe.filter((r) => r.surging).map((r) => r.symbol).sort();
    expect(surging).toContain('p0_idr');
    expect(surging).toContain('p1_idr');
    const ent = d.entries.map((e) => e.symbol);
    for (const s of [...crowded, ...surging]) expect(ent).not.toContain(s);
    expect(ent).toContain('p3_idr');
  });

  it('does not filter when too few pairs have data, and reports them as unfiltered', () => {
    const d = decideVote({ bars: market(up(1.003), { x_idr: { f: up(1.01), vol: 1e6 } }), benchmark: 'btc_idr', windowStart, held: new Map(), funding: new Map() });
    expect(alts(d.entries.map((e) => e.symbol))).toEqual(['x_idr']);
    expect(alts(d.unfiltered)).toEqual(['x_idr']);
  });

  it('exits on the chandelier stop (close below highest close since entry - 3 ATR), even if the breach was on an earlier bar', () => {
    // rises then drops 25% over the last 3 bars
    const f = (i: number) => (i < 290 ? 100 * 1.01 ** i : 100 * 1.01 ** 289 * 0.9 ** (i - 289));
    const held = new Map([['x_idr', { entryBarTime: END - 30 * DAY }]]);
    const d = decideVote({ bars: market(up(1.003), { x_idr: { f, vol: 1e6 } }), benchmark: 'btc_idr', windowStart, held });
    expect(d.exits.map((e) => e.symbol)).toEqual(['x_idr']);
    expect(d.exits[0]!.reason).toBe('trail_stop');
    // the price then recovers on the last bar: the earlier breach still forces the exit
    const g = (i: number) => (i === 299 ? 100 * 1.01 ** 289 : f(i));
    const d2 = decideVote({ bars: market(up(1.003), { x_idr: { f: g, vol: 1e6 } }), benchmark: 'btc_idr', windowStart, held });
    expect(d2.exits.map((e) => e.reason)).toEqual(['trail_stop']);
  });

  it('holds a steady winner, exits at the 60-bar cap, and exits whatever the regime', () => {
    const held = (n: number) => new Map([['x_idr', { entryBarTime: END - (n - 1) * DAY }]]);
    const d59 = decideVote({ bars: market(up(1.003), { x_idr: { f: up(1.01), vol: 1e6 } }), benchmark: 'btc_idr', windowStart, held: held(59) });
    expect(d59.exits).toEqual([]);
    expect(d59.trail.get('x_idr')?.bars).toBe(59);
    const d60 = decideVote({ bars: market(up(0.998), { x_idr: { f: up(1.01), vol: 1e6 } }), benchmark: 'btc_idr', windowStart, held: held(60) });
    expect(d60.tradeable).toBe(false);
    expect(d60.exits.map((e) => e.reason)).toEqual(['max_hold']);
  });

  it('a position whose entry bar is not finalized yet has no trail and no exit', () => {
    const d = decideVote({ bars: market(up(1.003), { x_idr: { f: up(1.01), vol: 1e6 } }), benchmark: 'btc_idr', windowStart, held: new Map([['x_idr', { entryBarTime: END + DAY }]]) });
    expect(d.trail.has('x_idr')).toBe(false);
    expect(d.exits).toEqual([]);
  });

  it('defaults are the researched configuration', () => {
    expect(VOTE_DEFAULTS.pullbackMin).toBe(0);
    expect(VOTE_DEFAULTS).toMatchObject({ topN: 10, minVotes: 3, trailAtrMult: 3, maxHoldBars: 60, riskPct: 0.003, capPct: 0.05, slots: 10 });
  });
});
