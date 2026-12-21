import { describe, expect, it } from 'vitest';
import { ASSUMED_SLIP_BPS, pairReality, quantile, renderReality, summaryLine, verdictFor, walkBook, type BookSnap, type Level, type RealityFile } from './reality.js';

describe('walkBook', () => {
  const asks: Level[] = [[100, 10], [101, 10], [110, 100]];
  it('a small buy fills at the best ask: zero impact', () => {
    const r = walkBook(asks, 500, 'buy')!;
    expect(r.impactBps).toBeCloseTo(0, 6);
    expect(r.filled).toBe(true);
  });
  it('a buy that sweeps two levels pays the average price', () => {
    // 10 @100 = 1000 IDR, then 1010 IDR more @101 (10 coins): average = 2010 / 20 = 100.5
    const r = walkBook(asks, 2010, 'buy')!;
    expect(r.impactBps).toBeCloseTo((100.5 / 100 - 1) * 10_000, 4);
    expect(r.filled).toBe(true);
  });
  it('a sell walks the bids downward and the quantity is worth the notional at the best bid', () => {
    const bids: Level[] = [[100, 5], [98, 20]];
    // 10 coins (1000 IDR / 100): 5 @100 + 5 @98 = 990 -> average 99
    const r = walkBook(bids, 1000, 'sell')!;
    expect(r.impactBps).toBeCloseTo(100, 4);
    expect(r.filled).toBe(true);
  });
  it('reports thin when the stored levels cannot absorb the order, and bad input as null', () => {
    expect(walkBook([[100, 1]], 10_000, 'buy')!.filled).toBe(false);
    expect(walkBook([[100, 1]], 10_000, 'sell')!.filled).toBe(false);
    expect(walkBook([], 1000, 'buy')).toBeNull();
    expect(walkBook(asks, 0, 'buy')).toBeNull();
    expect(walkBook([[0, 5]], 100, 'buy')).toBeNull();
  });
});

describe('pairReality', () => {
  const snap = (qty: number): BookSnap => ({ bids: [[99, qty], [98, qty]], asks: [[100, qty], [101, qty]] });
  it('needs enough usable snapshots', () => {
    expect(pairReality('a_idr', Array.from({ length: 5 }, () => snap(1000)))).toBeNull();
  });
  it('a deep book costs nothing extra at the paper size; a thin one costs more and is flagged', () => {
    const deep = pairReality('deep_idr', Array.from({ length: 30 }, () => snap(1e6)))!;
    expect(deep.spreadMedBps).toBeGreaterThan(90);
    expect(deep.sizes[0]!.buyMed).toBeCloseTo(0, 6);
    expect(deep.sizes[0]!.overAssumed).toBe(0);
    const thin = pairReality('thin_idr', Array.from({ length: 30 }, () => snap(3000)))!; // 500k IDR buys 5000 coins: sweeps 100 and 101
    expect(thin.sizes[0]!.buyMed).toBeGreaterThan(ASSUMED_SLIP_BPS);
    expect(thin.sizes[0]!.overAssumed).toBe(1);
    expect(thin.sizes[2]!.thin).toBe(1);
  });
  it('quantile interpolates', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([], 0.5)).toBeNaN();
  });
});

const file = (pairs: ReturnType<typeof pairReality>[]): RealityFile => ({ version: 1, at: Date.UTC(2026, 11, 20, 8), from: 0, to: Date.UTC(2026, 11, 20, 8), pairs: pairs.filter((p) => p !== null) as RealityFile['pairs'], skipped: 0 });

describe('verdict and page', () => {
  const deep = pairReality('deep_idr', Array.from({ length: 30 }, () => ({ bids: [[99, 1e6], [98, 1e6]] as Level[], asks: [[100, 1e6], [101, 1e6]] as Level[] })));
  const thin = pairReality('thin_idr', Array.from({ length: 30 }, () => ({ bids: [[99, 3000], [90, 1e6]] as Level[], asks: [[100, 3000], [110, 1e6]] as Level[] })));
  it('no data gives no verdict and a placeholder page', () => {
    expect(verdictFor(null)).toBeNull();
    expect(renderReality(null, 1)).toContain('Belum ada data biaya');
  });
  it('deep books: the assumption is enough', () => {
    expect(verdictFor(file([deep]))!.kind).toBe('good');
  });
  it('mixed books: warns about the expensive coin; all-thin books: the assumption is too cheap', () => {
    expect(verdictFor(file([deep, deep, thin]))!.kind).toBe('warn');
    expect(verdictFor(file([thin]))!.kind).toBe('bad');
  });
  it('renders the table, the paper assumption and the nav entry', () => {
    const html = renderReality(file([deep, thin]), Date.UTC(2026, 11, 20, 9));
    expect(html).toContain('DEEP');
    expect(html).toContain('THIN');
    expect(html).toContain('aria-current="page">Biaya nyata');
    expect(html).toContain('bps');
    expect(html).not.toContain('<script');
  });
});

describe('summaryLine', () => {
  it('is null without data and one plain line with data', () => {
    expect(summaryLine(null)).toBeNull();
    const deep = pairReality('deep_idr', Array.from({ length: 30 }, () => ({ bids: [[99, 1e6], [98, 1e6]] as Level[], asks: [[100, 1e6], [101, 1e6]] as Level[] })));
    const line = summaryLine(file([deep]))!;
    expect(line).not.toContain('\n');
    expect(line).not.toContain('<');
    expect(line).toContain('DEEP');
    expect(line).toContain('Terukur 1 koin');
  });
});
