import { describe, expect, it } from 'vitest';
import { renderDashboard, warningText } from './dashboard.js';
import type { PaperState, TickReport } from './state.js';

const rep = (over: Partial<TickReport>): TickReport => ({
  at: 1, asOf: '2026-12-08', regime: 'BEAR', macroOk: false, tradeable: false, target: [], ranked: [], actions: [], warnings: [],
  equityIdr: '10000000', cashIdr: '10000000', reserveRatio: '1.0000', cryptoAllocation: '0.0000', positions: [], reconciled: true, mismatches: [], ...over,
});
const st = (reports: TickReport[]): PaperState => ({
  version: 1, ledgerEvents: [{ type: 'deposit', idr: '10000000' }], journal: [], venue: {} as never, stops: {}, lastAsOf: null, day: null, reports,
});

describe('renderDashboard', () => {
  it('renders the cash state in Indonesian with the limits, page navigation and no scripts', () => {
    const html = renderDashboard(st([rep({})]), Date.UTC(2026, 11, 9, 10));
    expect(html).toContain('lang="id"');
    expect(html).toContain('Semua tunai');
    expect(html).toContain('cadangan 100,0% (minimal 30%)');
    expect(html).not.toContain('href="/system"'); // a static export has no server pages to link to
    expect(html).not.toContain('<script');
    expect(html).not.toContain('data-action');
    expect(html).toContain('viewport');
  });

  it('shows positions, P&L sign, and escapes untrusted text', () => {
    const html = renderDashboard(
      st([rep({ equityIdr: '10100000' }), rep({ asOf: '2026-12-09', equityIdr: '10250000', tradeable: true, regime: 'BULL', macroOk: true, warnings: ['<img src=x onerror=1>'], positions: [{ symbol: 'eth_idr', qty: '0.5', valueIdr: '2000000', stop: '3800000' }] })]),
      Date.UTC(2026, 11, 10),
    );
    expect(html).toContain('Di pasar, 1 posisi');
    expect(html).toContain('ETH');
    expect(html).toContain('+Rp250.000');
    expect(html).toContain('Perlu perhatian');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img');
  });

  it('only the latest decision raises warnings, translated; skipped retries stay out of the daily table', () => {
    const html = renderDashboard(
      st([
        rep({ asOf: '2026-12-07', warnings: ['no order book for doge_idr'] }),
        rep({ asOf: null as never, skipped: 'no_benchmark_data', at: Date.UTC(2026, 11, 9, 0, 5) }),
        rep({ asOf: '2026-12-08', warnings: ['funding/volume filters inactive for 12 of the liquid pairs (no Binance data)'] }),
      ]),
      Date.UTC(2026, 11, 9, 10),
    );
    expect(html).not.toContain('DOGE');
    expect(html).toContain('Filter funding dan volume tidak berlaku untuk 12 koin likuid');
    expect(html).not.toContain('Dilewati: data BTC');
  });

  it('live view adds the control panel and the nonce script; paused shows in the headline', () => {
    const s = st([rep({}), rep({ asOf: '2026-12-09' })]);
    const html = renderDashboard(s, Date.UTC(2026, 11, 10), {
      control: { paused: true, tickRequestId: 't1', flattenRequestId: null, log: [{ at: 1, action: 'pause', by: 'ops' }] },
      ack: { handledTick: null, handledFlatten: null, last: null },
      heartbeat: { at: Date.UTC(2026, 11, 10) - 30_000, result: 'ok', universe: 25, newestBar: '2026-12-09' },
      disk: { totalBytes: 30e9, freeBytes: 20e9 },
      nonce: 'abc123',
    });
    expect(html).toContain('Pembelian dijeda');
    expect(html).toContain('data-action="resume"');
    expect(html).toContain('Keputusan diminta');
    expect(html).toContain('nonce="abc123"');
    expect(html).toContain('data-page="v2"');
    expect(html).toContain('Program aktif');
    expect(html).toContain('Jeda oleh ops');
  });

  it('vote lane: signals and filter flags per liquid pair, links to the charts, its own CSV and limits', () => {
    const r = rep({
      regime: 'on', macroOk: true, tradeable: true, target: ['sol_idr'],
      vote: {
        universe: [
          { symbol: 'sol_idr', votes: 4, crowded: false, surging: false, funding14d: 0.0001, surge: 0.12 },
          { symbol: 'pepe_idr', votes: 5, crowded: true, surging: false, funding14d: 0.0009, surge: 0.4 },
          { symbol: 'xrp_idr', votes: 1, crowded: false, surging: true, funding14d: null, surge: null },
        ],
        exits: [], coverage: '300/305 pairs have the 2026-12-08 bar', unfiltered: 0, excluded: 2,
      },
    });
    const html = renderDashboard(st([r]), Date.UTC(2026, 11, 9, 10), {
      control: { paused: false, tickRequestId: null, flattenRequestId: null, log: [] },
      ack: { handledTick: null, handledFlatten: null, last: null },
      heartbeat: null, disk: null, nonce: 'n',
    }, 'vote');
    expect(html).toContain('aria-current="page"><span class="lw">Strategi </span>Vote');
    expect(html).toContain('data-page="vote"');
    expect(html).toContain('BTC di atas rata-rata 200 hari');
    expect(html).toContain('Funding terlalu ramai');
    expect(html).toContain('Volume melonjak');
    expect(html).toContain('4 dari 6');
    expect(html).toContain('0,090%');
    expect(html).toContain('href="/charts#pepe_idr"');
    expect(html).toContain('href="/export/fills.csv?lane=vote"');
    expect(html).toContain('dari 10');
  });
});

describe('warningText', () => {
  it('translates known strategy warnings and leaves unknown ones as they are', () => {
    expect(warningText('exit sol_idr (trail_stop) postponed: no fresh book')).toBe('Penjualan SOL ditunda: buku order tidak terbaru.');
    expect(warningText('data incomplete after 6:00 UTC (25/25 pairs have the bar): entries halted, exits still run')).toContain('pembelian ditahan');
    expect(warningText('something new')).toBe('something new');
  });
});
