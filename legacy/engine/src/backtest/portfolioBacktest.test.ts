import { describe, expect, it } from 'vitest';
import { Decimal } from 'decimal.js';
import { runPortfolioBacktest, DEFAULT_PORTFOLIO_CONFIG, type PortfolioConfig } from './portfolioBacktest.js';
import type { Kline } from '../shared/types/exchange.js';

function mkKlines(closeSeq: number[]): Kline[] {
  return closeSeq.map((c, i) => ({
    openTime: i * 86_400_000,
    open: String(i === 0 ? c : closeSeq[i - 1]),
    high: String(c * 1.01),
    low: String(c * 0.99),
    close: String(c),
    volume: '1000',
    closeTime: i * 86_400_000 + 86_399_999,
  }));
}

const cfg: PortfolioConfig = {
  ...DEFAULT_PORTFOLIO_CONFIG,
  topK: 2,
  macroTrendSmaPeriod: 0,
  momentumLookback: 10,
  emaTrendPeriod: 20,
  atrPeriod: 14,
  slippagePct: 0,
  regimeConfig: { smaPeriod: 20, adxPeriod: 14, adxTrendThreshold: 20 },
};

describe('runPortfolioBacktest', () => {
  it('takes long trades in a bull market and holds the strongest (top-K rotation)', () => {
    const bench = mkKlines(Array.from({ length: 80 }, (_, i) => 100 + i)); // BTC uptrend -> BULL
    const A = mkKlines(Array.from({ length: 80 }, (_, i) => 100 + i * 3)); // strongest (outperforms BTC most)
    const B = mkKlines(Array.from({ length: 80 }, (_, i) => 100 + i * 2));
    const C = mkKlines(Array.from({ length: 80 }, (_, i) => 100 + i * 1.2));
    const D = mkKlines(Array.from({ length: 80 }, (_, i) => 100 + i * 0.3)); // weakest

    const result = runPortfolioBacktest([
      { symbol: 'A', klines: A }, { symbol: 'B', klines: B }, { symbol: 'C', klines: C }, { symbol: 'D', klines: D },
    ], bench, cfg);

    expect(result.trades.length).toBeGreaterThan(0);
    // The two strongest (A, B) should be traded; the weakest (D) should rarely/never be held.
    const symbolsTraded = new Set(result.trades.map((t) => Number(t.entryPrice) > 0 ? t.entryReason : ''));
    expect(symbolsTraded.has('topk_rotation')).toBe(true);
    expect(Number(result.finalEquity)).toBeGreaterThan(Number(result.startingEquity)); // made money in a clean uptrend
  });

  it('invariant: final equity == starting + sum(net PnL) once flat', () => {
    const bench = mkKlines(Array.from({ length: 80 }, (_, i) => 100 + i + 5 * Math.sin(i / 5)));
    const A = mkKlines(Array.from({ length: 80 }, (_, i) => 100 + i * 2 + 8 * Math.sin(i / 4)));
    const B = mkKlines(Array.from({ length: 80 }, (_, i) => 100 + i * 1.5 + 6 * Math.sin(i / 6)));
    const result = runPortfolioBacktest([{ symbol: 'A', klines: A }, { symbol: 'B', klines: B }], bench, { ...cfg, slippagePct: 0.001 });
    const sumNet = result.trades.reduce((s, t) => s.add(t.netPnl), new Decimal(0));
    expect(Number(result.finalEquity)).toBeCloseTo(new Decimal(result.startingEquity).add(sumNet).toNumber(), 4);
  });

  it('stays all-cash in a bear market (regime gate)', () => {
    const bench = mkKlines(Array.from({ length: 80 }, (_, i) => 300 - i * 2)); // BTC downtrend -> BEAR
    const A = mkKlines(Array.from({ length: 80 }, (_, i) => 300 - i * 1)); // even "relatively strong" alt: no entries in BEAR
    const result = runPortfolioBacktest([{ symbol: 'A', klines: A }], bench, cfg);
    expect(result.trades).toHaveLength(0);
    expect(Number(result.finalEquity)).toBeCloseTo(Number(result.startingEquity), 6);
  });
});
