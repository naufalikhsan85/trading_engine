import { describe, expect, it } from 'vitest';
import { MIN_TURNOVER, computeMovers, renderTrending, watchedPairs, type TrendingFile, type CandleRow } from './trending.js';
import { renderChartsPage } from './charts.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 17, 5);
const LAST = Math.floor(NOW / DAY) * DAY - DAY; // newest closed bar

/** 31 daily bars ending at `LAST`; close follows `f(i)`, volume is constant. */
const series = (symbol: string, f: (i: number) => number, volume: number, lastShift = 0): CandleRow[] =>
  Array.from({ length: 31 }, (_, i) => ({ symbol, openTime: LAST - (30 - i) * DAY - lastShift, close: f(i), volume }));

describe('computeMovers', () => {
  it('7d and 30d change, turnover and the 7d-vs-30d surge', () => {
    // price doubles over the month; volume jumps 3x in the last 7 bars
    const rows = series('aaa_idr', (i) => 1000 + (i / 30) * 1000, 1e6).map((r, i) => ({ ...r, volume: i >= 24 ? 3e6 : 1e6 }));
    const { all, scanned } = computeMovers(rows, NOW, new Set(['aaa_idr']));
    expect(scanned).toBe(1);
    const m = all[0]!;
    expect(m.pair).toBe('aaa_idr');
    expect(m.change30d).toBeCloseTo(1, 6);
    expect(m.change7d).toBeCloseTo(2000 / (1000 + (23 / 30) * 1000) - 1, 6);
    expect(m.surge).toBeGreaterThan(1.8);
    expect(m.turnover).toBeGreaterThan(MIN_TURNOVER);
    expect(m.watched).toBe(true);
  });
  it('skips thin, short, stale, non-IDR and broken series', () => {
    const rows = [
      ...series('thin_idr', () => 10, 1), // turnover far below the floor
      ...series('short_idr', () => 1000, 1e6).slice(5), // < 31 bars
      ...series('stale_idr', () => 1000, 1e6, 5 * DAY), // newest bar 5 days old
      ...series('btc_usdt', () => 1000, 1e6),
      ...series('jump_idr', (i) => (i === 15 ? 100_000 : 1000), 1e6), // >20x jump = data error
      ...series('ok_idr', (i) => 1000 + (i % 3) * 10, 1e6), // varying close: constant closes count as stale data
    ];
    expect(computeMovers(rows, NOW, new Set()).all.map((m) => m.pair)).toEqual(['ok_idr']);
  });
});

const file: TrendingFile = {
  version: 1,
  at: NOW,
  snapshotAt: NOW - 3_600_000,
  coins: [
    { rank: 1, symbol: 'sui', name: 'Sui <b>x</b>', marketCapRank: 37, pair: 'sui_idr', change7d: 0.12 },
    { rank: 2, symbol: 'gen', name: 'GenLayer', marketCapRank: 435, pair: null, change7d: null },
  ],
  categories: ['Solana Meme', '<script>x</script>'],
  gainers: [{ pair: 'sui_idr', change7d: 0.12, change30d: -0.05, turnover: 4e9, surge: 1.4, watched: true }],
  surging: [{ pair: 'xyz_idr', change7d: -0.02, change30d: 0.3, turnover: 2e8, surge: 3.2, watched: false }],
  pairsScanned: 290,
};

describe('renderTrending', () => {
  it('shows trending coins with Indodax availability, movers and the information-only warning; escapes everything', () => {
    const h = renderTrending(file, new Set(['sui_idr']));
    expect(h).toContain('Sedang ramai');
    expect(h).toContain('Hanya informasi, tidak memengaruhi keputusan beli');
    expect(h).toContain('SUI');
    expect(h).toContain('Tidak ada'); // GEN is not on Indodax
    expect(h).toContain('Dipantau strategi');
    expect(h).toContain('3,2×');
    expect(h).toContain('+12,0%');
    expect(h).toContain('290 pasangan IDR');
    expect(h).not.toContain('<b>x');
    expect(h).not.toContain('<script>x');
  });
  it('has an honest empty state', () => {
    expect(renderTrending(null, new Set())).toContain('Data belum tersedia');
    expect(renderTrending({ ...file, coins: [], categories: [], snapshotAt: null }, new Set())).toContain('Belum ada catatan tren');
  });
  it('watchedPairs takes the universe and held pairs, not the benchmark or watch-only pairs', () => {
    const w = watchedPairs({ pairs: [{ symbol: 'btc_idr', role: 'benchmark' }, { symbol: 'a_idr', role: 'universe' }, { symbol: 'b_idr', role: 'held' }, { symbol: 'hart_idr', role: 'watch' }] });
    expect([...w].sort()).toEqual(['a_idr', 'b_idr']);
  });
  it('the charts page carries the section, also when the charts themselves are not built yet', () => {
    const html = renderChartsPage(null, null, NOW, file);
    expect(html).toContain('Grafik belum tersedia');
    expect(html).toContain('Sedang ramai');
    expect(renderChartsPage(null, null, NOW)).toContain('Data belum tersedia');
  });
});
