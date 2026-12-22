import { price } from './ui.js';
import { describe, expect, it } from 'vitest';
import { decideVote, type VoteBar } from '@algo/strategy';
import { CHART_SCRIPT, buildVoteCharts, fmtPrice, pairStatus, renderChartsPage, svgCandles } from './charts.js';
import type { PaperState, TickReport } from './state.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 1);

/** n daily bars following `f(i)` for the close, with a small range around it. */
function series(n: number, f: (i: number) => number, vol = 1000): VoteBar[] {
  return Array.from({ length: n }, (_, i) => {
    const c = f(i);
    const o = i ? f(i - 1) : c;
    return { time: T0 + i * DAY, open: o, high: Math.max(o, c) * 1.01, low: Math.min(o, c) * 0.99, close: c, volume: vol };
  });
}

function state(over: Partial<PaperState> = {}): PaperState {
  return { version: 1, ledgerEvents: [], journal: [], venue: {} as PaperState['venue'], stops: {}, lastAsOf: null, day: null, reports: [], ...over };
}

function report(over: Partial<TickReport> = {}): TickReport {
  return {
    at: T0, asOf: '2026-09-01', regime: 'off', macroOk: false, tradeable: false, target: [], ranked: [], actions: [], warnings: [],
    equityIdr: '10000000', cashIdr: '10000000', reserveRatio: '1', cryptoAllocation: '0', positions: [], reconciled: true, mismatches: [],
    vote: { universe: [], exits: [], coverage: '', unfiltered: 0, excluded: 0 }, ...over,
  };
}

describe('buildVoteCharts', () => {
  const n = 260;
  const btc = series(n, (i) => (i < 200 ? 1e9 * (1 + i * 0.002) : 1e9 * (1.4 - (i - 200) * 0.01)));
  const aaa = series(n, (i) => 100 + i);
  const bbb = series(n, (i) => 50 + 10 * Math.sin(i / 9));
  const bars = new Map([['btc_idr', btc], ['aaa_idr', aaa], ['bbb_idr', bbb], ['zzz_idr', aaa]]);

  it('charts the benchmark, held positions and the latest universe, last N bars, in that order', () => {
    const entry = T0 + 240 * DAY;
    const st = state({ stops: { bbb_idr: `45|${entry}` }, reports: [report({ vote: { universe: [{ symbol: 'aaa_idr', votes: 4, crowded: false, surging: false, funding14d: null, surge: null }, { symbol: 'bbb_idr', votes: 1, crowded: false, surging: false, funding14d: null, surge: null }], exits: [], coverage: '', unfiltered: 0, excluded: 0 } })] });
    const c = buildVoteCharts(bars, st, T0 + n * DAY, 120);
    expect(c.pairs.map((p) => [p.symbol, p.role])).toEqual([['btc_idr', 'benchmark'], ['bbb_idr', 'held'], ['aaa_idr', 'universe']]);
    for (const p of c.pairs) expect(p.t).toHaveLength(120);
    expect(c.asOf).toBe(btc[n - 1]!.time);
    expect(Object.keys(c.pairs[0]!.lines)).toEqual(['sma50', 'sma200']);
    expect(Object.keys(c.pairs[2]!.lines)).toEqual(['sma20', 'bbUpper']);
    // regime: on while BTC trends up above both averages, off once it falls below them
    // (bar 140 is shown first: SMA200 is not defined yet there, so the regime counts as off)
    expect(c.regime[0]!.on).toBe(false);
    expect(c.regime.find((r) => r.t === T0 + 200 * DAY)!.on).toBe(true);
    expect(c.regime[c.regime.length - 1]!.on).toBe(false);
    // a steady uptrend collects votes
    expect(c.pairs[2]!.votes[119]).toBeGreaterThanOrEqual(3);
  });

  it('trailing stop line starts at the entry bar and ends at the level decideVote uses', () => {
    const entry = T0 + 230 * DAY;
    const st = state({ stops: { bbb_idr: `45|${entry}` } });
    const c = buildVoteCharts(bars, st, T0 + n * DAY, 120);
    const p = c.pairs.find((x) => x.symbol === 'bbb_idr')!;
    const firstSet = p.trail!.findIndex((v) => v !== null);
    expect(p.t[firstSet]).toBe(entry);
    const d = decideVote({ bars, benchmark: 'btc_idr', windowStart: T0, held: new Map([['bbb_idr', { entryBarTime: entry }]]) });
    expect(p.trail![p.trail!.length - 1]).toBeCloseTo(d.trail.get('bbb_idr')!.stop, 4);
  });

  it('adds watched pairs at the end, never twice', () => {
    const st = state({ reports: [report({ vote: { universe: [{ symbol: 'aaa_idr', votes: 4, crowded: false, surging: false, funding14d: null, surge: null }], exits: [], coverage: '', unfiltered: 0, excluded: 0 } })] });
    const c = buildVoteCharts(bars, st, T0 + n * DAY, 120, 'btc_idr', ['zzz_idr', 'aaa_idr', 'nope_idr']);
    expect(c.pairs.map((p) => [p.symbol, p.role])).toEqual([['btc_idr', 'benchmark'], ['aaa_idr', 'universe'], ['zzz_idr', 'watch']]);
    expect(Object.keys(c.pairs[2]!.lines)).toEqual(['sma20', 'bbUpper']);
  });

  it('skips symbols without bars', () => {
    const st = state({ reports: [report({ vote: { universe: [{ symbol: 'nope_idr', votes: 3, crowded: false, surging: false, funding14d: null, surge: null }], exits: [], coverage: '', unfiltered: 0, excluded: 0 } })] });
    expect(buildVoteCharts(bars, st, T0 + n * DAY).pairs.map((p) => p.symbol)).toEqual(['btc_idr']);
  });
});

describe('pairStatus', () => {
  const p = { symbol: 'aaa_idr', role: 'universe' as const, t: [T0], o: [1], h: [1], l: [1], c: [1], votes: [4], lines: {}, trail: null };
  const row = (o: object) => ({ vote: { universe: [{ symbol: 'aaa_idr', votes: 4, crowded: false, surging: false, funding14d: null, surge: null, ...o }], exits: [], coverage: '', unfiltered: 0, excluded: 0 } });
  it('explains why a setup was not bought', () => {
    expect(pairStatus(p, state(), report({ tradeable: false })).label).toBe('Siap, menunggu');
    expect(pairStatus(p, state(), report({ tradeable: true, ...row({ crowded: true }) })).detail).toContain('funding');
    expect(pairStatus(p, state(), report({ tradeable: true, ...row({ surging: true }) })).detail).toContain('volume');
    expect(pairStatus({ ...p, votes: [2] }, state(), report()).label).toBe('Tidak ada sinyal');
    expect(pairStatus({ ...p, role: 'watch' }, state(), report({ tradeable: true })).label).toBe('Dipantau');
  });
  it('reports orders and holdings first', () => {
    expect(pairStatus(p, state(), report({ tradeable: true, actions: [{ symbol: 'aaa_idr', action: 'buy', reason: 'liq#1 votes 4/6 size 3.0%' }] })).label).toBe('Beli');
    expect(pairStatus(p, state(), report({ actions: [{ symbol: 'aaa_idr', action: 'sell', reason: 'trail_stop' }] })).detail).toContain('batas jual');
    expect(pairStatus({ ...p, trail: [0.9] }, state({ stops: { aaa_idr: `0.9|${T0}` } }), report()).label).toBe('Dipegang');
  });
});

describe('rendering', () => {
  const n = 260;
  const bars = new Map([['btc_idr', series(n, (i) => 1e9 + i * 1e6)], ['aaa_idr', series(n, (i) => 100 + i)]]);
  const buyAt = T0 + (n - 5) * DAY + 3_600_000;
  const st = state({
    stops: { aaa_idr: `300|${T0 + (n - 5) * DAY}` },
    ledgerEvents: [{ id: 'd', at: T0, type: 'deposit', idr: '10000000' }, { id: 'b', at: buyAt, type: 'buy_fill', symbol: 'aaa_idr', qty: '10', price: '355', feeIdr: '7' }],
    reports: [report({ tradeable: true, regime: 'on', macroOk: true })],
  });
  const c = buildVoteCharts(bars, st, T0 + n * DAY);

  it('draws candles, the trailing stop, a buy marker with its tooltip and an accessible label', () => {
    const svg = svgCandles(c.pairs[1]!, c.regime, [{ at: buyAt, symbol: 'aaa_idr', side: 'buy', qty: 10, price: 355, feeIdr: 7, pnlIdr: 0 }]);
    expect(svg).toContain('class="cu"');
    expect(svg).toContain('class="trail"');
    expect(svg).toContain('class="mb"');
    expect(svg).toContain('<title>Beli 10 pada Rp355,');
    expect(svg).toMatch(/aria-label="Candle harian AAA, 120 hari sampai/);
    expect(svg).toContain('class="reg"');
  });

  it('one stray print does not flatten the chart: the scale follows the bodies, the wick is clipped, no negative prices', () => {
    const q = { ...c.pairs[1]!, lines: {}, trail: null };
    const h = [...q.h];
    h[60] = h[60]! * 400;
    const svg = svgCandles({ ...q, h }, c.regime, []);
    const mult: Record<string, number> = { rb: 1e3, jt: 1e6, M: 1e9 };
    const labels = [...svg.matchAll(/<text class="ax" x="[\d.]+" y="[\d.]+">(-?[\d.,]+)(?: (rb|jt|M))?<\/text>/g)].map((m) => Number(m[1]!.replace(/\./g, '').replace(',', '.')) * (m[2] ? mult[m[2]]! : 1));
    expect(labels).toHaveLength(5);
    expect(Math.min(...labels)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...labels)).toBeLessThan(Math.max(...q.c) * 1.6);
    expect(svg).toContain(price(h[60]!)); // the tooltip keeps the real high
  });

  it('interactive: range switch (30 / 60 / all) without script, zoom keeps the scale, scale data for the crosshair', () => {
    const all = svgCandles(c.pairs[1]!, c.regime, []);
    const z30 = svgCandles(c.pairs[1]!, c.regime, [], 30);
    expect(all).toContain('data-lo="');
    expect(all).toMatch(/data-pt="10" data-ph="250"/);
    expect((z30.match(/class="hov"/g) ?? []).length).toBe(30);
    expect((all.match(/class="hov"/g) ?? []).length).toBe(120);
    expect(svgCandles(c.pairs[1]!, c.regime, [], 500)).toBe(all); // longer than the data = all of it
    const html = renderChartsPage(c, st, T0 + n * DAY);
    expect(html).toContain('id="r-aaa_idr-0"');
    expect(html).toContain('30 hari');
    expect(html).toContain('60 hari');
    expect(html).toContain('Semua (120 hari)');
    expect(html).toMatch(/<input class="rg r3" type="radio" name="r-aaa_idr" id="r-aaa_idr-2" checked>/);
    expect(html).toContain('data-votes="');
    // radios and views must be siblings, or `:checked ~ .vN` never shows a chart
    const block = html.slice(html.indexOf('class="rng"'), html.indexOf('</section>', html.indexOf('class="rng"')));
    expect(block).not.toContain('rngbar');
    expect(block.indexOf('class="rg r1"')).toBeLessThan(block.indexOf('class="cwrap rv v1"'));
    expect(block.match(/<input /g)).toHaveLength(3);
    expect(block.match(/class="cwrap rv v\d"/g)).toHaveLength(3);
  });

  it('script: only with a nonce, parses, has no network or storage access and no dynamic code', () => {
    expect(renderChartsPage(c, st, T0 + n * DAY, null, 'abc123')).toContain('<script nonce="abc123">');
    expect(() => new Function(CHART_SCRIPT)).not.toThrow();
    expect(CHART_SCRIPT).not.toMatch(/fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage|document\.cookie|eval\(|innerHTML|new Function/);
  });

  it('page: summary table, one chart per pair, spot-only wording, no script without a nonce', () => {
    const html = renderChartsPage(c, st, T0 + n * DAY);
    expect(html).toContain('id="btc_idr"');
    expect(html).toContain('id="aaa_idr"');
    expect(html).toContain('Tren naik');
    expect(html).toContain('Dipegang');
    expect(html).toContain('bukan short');
    expect(html).toContain('aria-current="page">Grafik');
    expect(html).not.toContain('<script');
  });

  it('page without data explains when it appears; symbols are escaped', () => {
    expect(renderChartsPage(null, null, T0)).toContain('Grafik belum tersedia');
    const evil = { ...c, pairs: [{ ...c.pairs[1]!, symbol: '<b>x_idr' }] };
    expect(renderChartsPage(evil, null, T0)).not.toContain('<b>x');
  });

  it('compact prices', () => {
    expect(fmtPrice(1_523_000_000)).toBe('1,52 M');
    expect(fmtPrice(845_300_000)).toBe('845,3 jt');
    expect(fmtPrice(12_400)).toBe('12,4 rb');
    expect(fmtPrice(4_250)).toBe('4.250');
    expect(fmtPrice(0.015312)).toBe('0,0153');
  });
});
