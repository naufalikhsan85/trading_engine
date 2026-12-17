import { describe, expect, it } from 'vitest';
import { decidePortfolioTarget, type StrategySignalConfig } from './portfolioStrategy.js';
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

const cfg: StrategySignalConfig = {
  topK: 2,
  momentumLookback: 10,
  emaTrendPeriod: 20,
  atrPeriod: 14,
  atrMultStop: 2,
  macroTrendSmaPeriod: 0,
  minRelativeStrength: 0,
  volumeConfirm: false,
  volumeSmaPeriod: 20,
  breakoutConfirm: false,
  breakoutLookback: 20,
  allowSideways: false,
  regimeConfig: { smaPeriod: 20, adxPeriod: 14, adxTrendThreshold: 20 },
};

describe('decidePortfolioTarget', () => {
  it('in a bull market, targets the K strongest by relative strength', () => {
    const bench = mkKlines(Array.from({ length: 80 }, (_, i) => 100 + i));
    const A = mkKlines(Array.from({ length: 80 }, (_, i) => 100 + i * 3)); // strongest
    const B = mkKlines(Array.from({ length: 80 }, (_, i) => 100 + i * 2));
    const C = mkKlines(Array.from({ length: 80 }, (_, i) => 100 + i * 1.2));
    const D = mkKlines(Array.from({ length: 80 }, (_, i) => 100 + i * 0.3)); // weakest

    const target = decidePortfolioTarget(
      [{ symbol: 'A', klines: A }, { symbol: 'B', klines: B }, { symbol: 'C', klines: C }, { symbol: 'D', klines: D }],
      bench,
      cfg,
    );

    expect(target.tradeable).toBe(true);
    expect(target.regime).toBe('BULL');
    expect(target.topK).toEqual(['A', 'B']); // top-2 strongest, in RS order
    expect(target.ranked[0]!.symbol).toBe('A');
    expect(target.ranked[0]!.stopLevel).toBeLessThan(target.ranked[0]!.close); // ATR stop below entry
  });

  it('in a bear market, is not tradeable and targets nothing (all-cash)', () => {
    const bench = mkKlines(Array.from({ length: 80 }, (_, i) => 300 - i * 2));
    const A = mkKlines(Array.from({ length: 80 }, (_, i) => 300 - i));
    const target = decidePortfolioTarget([{ symbol: 'A', klines: A }], bench, cfg);
    expect(target.tradeable).toBe(false);
    expect(target.topK).toEqual([]);
  });
});
