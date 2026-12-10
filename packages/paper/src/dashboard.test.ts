import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard.js';
import type { PaperState, TickReport } from './state.js';

const rep = (over: Partial<TickReport>): TickReport => ({
  at: 1, asOf: '2026-12-08', regime: 'BEAR', macroOk: false, tradeable: false, target: [], ranked: [], actions: [], warnings: [],
  equityIdr: '10000000', cashIdr: '10000000', reserveRatio: '1.0000', cryptoAllocation: '0.0000', positions: [], reconciled: true, mismatches: [], ...over,
});
const st = (reports: TickReport[]): PaperState => ({
  version: 1, ledgerEvents: [{ type: 'deposit', idr: '10000000' }], journal: [], venue: {} as never, stops: {}, lastAsOf: null, day: null, reports,
});

describe('renderDashboard', () => {
  it('renders cash state with limits and no scripts', () => {
    const html = renderDashboard(st([rep({})]), Date.UTC(2026, 11, 9, 10));
    expect(html).toContain('All cash');
    expect(html).toContain('IDR reserve');
    expect(html).toContain('100.0%');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('data-action');
    expect(html).toContain('viewport');
  });
  it('shows positions, P&L sign, and escapes untrusted text', () => {
    const html = renderDashboard(
      st([rep({ equityIdr: '10100000' }), rep({ asOf: '2026-12-09', equityIdr: '10250000', tradeable: true, regime: 'BULL', macroOk: true, warnings: ['<img src=x onerror=1>'], positions: [{ symbol: 'eth_idr', qty: '0.5', valueIdr: '2000000', stop: '3800000' }] })]),
      Date.UTC(2026, 11, 10),
    );
    expect(html).toContain('In the market');
    expect(html).toContain('eth_idr');
    expect(html).toContain('+Rp250.000');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img');
  });

  it('live view adds control, system health, nonce script; paused shows the banner', () => {
    const s = st([rep({}), rep({ asOf: '2026-12-09' })]);
    const html = renderDashboard(s, Date.UTC(2026, 11, 10), {
      control: { paused: true, tickRequestId: 't1', flattenRequestId: null, log: [{ at: 1, action: 'pause', by: 'ops' }] },
      ack: { handledTick: null, handledFlatten: null, last: null },
      heartbeat: { at: Date.UTC(2026, 11, 10) - 30_000, result: 'ok', universe: 25, newestBar: '2026-12-09' },
      disk: { totalBytes: 30e9, freeBytes: 20e9 },
      nonce: 'abc123',
    });
    expect(html).toContain('New entries paused');
    expect(html).toContain('data-action="resume"');
    expect(html).toContain('Tick requested');
    expect(html).toContain('nonce="abc123"');
    expect(html).toContain('daemon alive');
    expect(html).toContain('33% used');
  });

  it('vote lane: votes and filter flags per liquid pair, its own wording, and lane navigation in the live view', () => {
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
    expect(html).toContain('Momentum vote');
    expect(html).toContain('BTC above 200d avg');
    expect(html).toContain('crowded funding');
    expect(html).toContain('volume surge');
    expect(html).toContain('4/6');
    expect(html).toContain('0.090%');
    expect(html).toContain('aria-current="page">Momentum vote');
    expect(html).toContain('href="/export/fills.csv?lane=vote"');
    expect(html).toContain('max 10 at once');
  });
});
