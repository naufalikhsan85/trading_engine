import { describe, expect, it } from 'vitest';
import type { Bar } from '@algo/strategy';
import { buildFills, buildMarket, fillsCsv, renderHealth, renderHistory, renderLogSettings, renderMaker, renderMarket, healthSplit } from './panels.js';
import type { PaperState } from './state.js';

const state = (ledgerEvents: unknown[]): PaperState => ({ version: 1, ledgerEvents, journal: [], venue: {}, stops: {}, lastAsOf: null, day: null, reports: [] }) as unknown as PaperState;

describe('fills and realized PnL', () => {
  const st = state([
    { id: 'd', at: 1, type: 'deposit', idr: '1000000' },
    { id: 'b1', at: 2, type: 'buy_fill', symbol: 'eth_idr', qty: '2', price: '100', feeIdr: '1' },
    { id: 's1', at: 3, type: 'sell_fill', symbol: 'eth_idr', qty: '1', price: '120', feeIdr: '1' },
  ]);
  it('uses average cost including fees', () => {
    const r = buildFills(st);
    expect(r.fills).toHaveLength(2);
    expect(r.feesIdr).toBe(2);
    // avg cost = (200 + 1) / 2 = 100.5 ; proceeds 120 - fee 1 ; realized = 120 - 1 - 100.5
    expect(r.realizedIdr).toBeCloseTo(18.5, 9);
  });
  it('exports a CSV with a header', () => {
    expect(fillsCsv(st).split('\n')[0]).toBe('time_utc,symbol,side,qty,price,fee_idr,realized_pnl_idr');
  });
});

describe('market snapshot', () => {
  const series = (n: number, f: (i: number) => number): Bar[] => Array.from({ length: n }, (_, i) => ({ time: i * 86_400_000, open: f(i), high: f(i) * 1.01, low: f(i) * 0.99, close: f(i) }));
  it('classifies pairs and computes the BTC regime inputs', () => {
    const bars = new Map<string, Bar[]>([
      ['btc_idr', series(200, (i) => 100 + i)],
      ['eth_idr', series(200, (i) => 50 + i * 2)],
      ['doge_idr', series(200, () => 10)],
    ]);
    const liq = new Map([['btc_idr', 3], ['eth_idr', 2], ['doge_idr', 1]]);
    const m = buildMarket(bars, liq, { asOf: 'x', target: ['eth_idr'], ranked: [{ symbol: 'eth_idr', rs: 0.1 }], positions: [] }, 'btc_idr', 5);
    expect(m.btc?.macroOk).toBe(true);
    expect(m.rows.find((r) => r.symbol === 'eth_idr')?.status).toBe('target');
    expect(m.rows.find((r) => r.symbol === 'doge_idr')?.status).toBe('filtered');
    expect(m.rows[0]?.symbol).toBe('eth_idr'); // actionable rows first
  });
});

describe('panel rendering', () => {
  it('handles missing data without throwing and escapes content', () => {
    expect(renderMarket(null)).toContain('Keputusan terakhir');
    expect(renderHealth(null, null, 0)).toContain('Kesehatan data');
    expect(renderMaker(null)).toContain('Riset order maker');
    expect(renderHistory(state([]))).toContain('Laba-rugi dan transaksi');
    const html = renderLogSettings(['{"t":"2026-01-01T00:00:00Z","event":"<script>alert(1)</script>"}', 'not json <b>'], { reserve: '30%', alloc: '70%' }, { buy: '0.1', sell: '0.2' });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('not json &lt;b&gt;');
  });
});

describe('healthSplit', () => {
  it('separates pairs the collector no longer follows and flags only late live ones', () => {
    const h = { at: 0, perHour: { tickers: 1, trades: 0, books: 0, candles: 0 }, dbBytes: 0, tables: [], pairs: [
      { symbol: 'btc_idr', candleAgeMin: 156, tickerAgeSec: 9 },
      { symbol: 'eth_idr', candleAgeMin: 260, tickerAgeSec: 9 },
      { symbol: 'neon_idr', candleAgeMin: 1596, tickerAgeSec: null },
    ] } as never;
    const r = healthSplit(h);
    expect(r.live.map((p) => p.symbol)).toEqual(['btc_idr', 'eth_idr']);
    expect(r.dropped.map((p) => p.symbol)).toEqual(['neon_idr']);
    expect(r.stale.map((p) => p.symbol)).toEqual(['eth_idr']);
    expect(renderHealth(h, null, 0)).toContain('Tidak dipantau langsung lagi: NEON');
  });
});
