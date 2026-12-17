import { describe, expect, it } from 'vitest';
import { Decimal } from 'decimal.js';
import { runBacktest, type Strategy } from './backtest.js';
import { computeMetrics, maxDrawdownPct } from './metrics.js';
import type { Kline } from '../shared/types/exchange.js';

/** Builds hourly klines from close prices; high/low span the close by ±`wick` for SL/TP tests. */
function mkKlines(closeSeq: number[], wick = 0): Kline[] {
  return closeSeq.map((c, i) => ({
    openTime: i * 3_600_000,
    open: String(i === 0 ? c : closeSeq[i - 1]),
    high: String(c + wick),
    low: String(c - wick),
    close: String(c),
    volume: '1',
    closeTime: i * 3_600_000 + 3_599_999,
  }));
}

describe('runBacktest', () => {
  it('charges per-side fees and slippage; one winning take-profit trade', () => {
    // Enter at bar 1 (close 100), TP at 110 hit at bar 2 (high 110). No SL.
    const klines = mkKlines([100, 100, 110], 0);
    const strategy: Strategy = ({ i, position }) => {
      if (!position && i === 1) return { type: 'ENTER', takeProfit: 110, sizeFraction: 0.5, reason: 'test' };
      return { type: 'HOLD' };
    };

    const result = runBacktest(klines, strategy, {
      exchange: 'BINANCE',
      startingCapital: 10_000,
      slippagePct: 0,
    });

    expect(result.trades).toHaveLength(1);
    const trade = result.trades[0]!;
    expect(trade.exitReason).toBe('take_profit');
    expect(Number(trade.entryPrice)).toBeCloseTo(100, 6);
    expect(Number(trade.exitPrice)).toBeCloseTo(110, 6);
    // size 0.5 of 10_000 = 5_000 notional -> qty 50. gross = (110-100)*50 = 500.
    // fees = 5000*0.001 (buy) + 5500*0.001 (sell) = 5 + 5.5 = 10.5 -> net 489.5
    expect(Number(trade.grossPnl)).toBeCloseTo(500, 4);
    expect(Number(trade.netPnl)).toBeCloseTo(489.5, 4);
  });

  it('invariant: final equity == starting + sum(net PnL) once all positions are closed', () => {
    const klines = mkKlines([100, 102, 99, 105, 101, 108, 104, 110], 1);
    // Simple momentum-ish: enter when price rose vs previous close, exit when it falls.
    const strategy: Strategy = ({ i, history, position }) => {
      if (i === 0) return { type: 'HOLD' };
      const prev = Number(history[i - 1]!.close);
      const curr = Number(history[i]!.close);
      if (!position && curr > prev) return { type: 'ENTER', sizeFraction: 0.5, reason: 'up' };
      if (position && curr < prev) return { type: 'EXIT', reason: 'down' };
      return { type: 'HOLD' };
    };

    const result = runBacktest(klines, strategy, { exchange: 'BINANCE', startingCapital: 10_000, slippagePct: 0.001 });

    const sumNet = result.trades.reduce((s, t) => s.add(t.netPnl), new Decimal(0));
    const expectedFinal = new Decimal(result.startingEquity).add(sumNet);
    expect(Number(result.finalEquity)).toBeCloseTo(expectedFinal.toNumber(), 4);
    expect(result.trades.length).toBeGreaterThan(0);
  });

  it('trailing stop ratchets up and locks in profit as the winner runs', () => {
    // Explicit OHLC: rises 100->110->120 then pulls back. Trail 10% below high-water.
    const klines: Kline[] = [
      { openTime: 0, open: '100', high: '100', low: '100', close: '100', volume: '1', closeTime: 1 },
      { openTime: 1, open: '100', high: '112', low: '105', close: '110', volume: '1', closeTime: 2 },
      { openTime: 2, open: '110', high: '122', low: '110', close: '120', volume: '1', closeTime: 3 },
      { openTime: 3, open: '120', high: '121', low: '100', close: '105', volume: '1', closeTime: 4 },
    ];
    const strategy: Strategy = ({ i, position }) =>
      !position && i === 0 ? { type: 'ENTER', stopLoss: 90, trailStopPct: 0.1, sizeFraction: 0.5, reason: 't' } : { type: 'HOLD' };
    const result = runBacktest(klines, strategy, { exchange: 'BINANCE', startingCapital: 10_000, slippagePct: 0 });
    const trade = result.trades[0]!;
    // high-water 120 -> trail stop 108; bar 3 low 100 crosses it -> exit ~108 (locked-in gain, not the 90 stop)
    expect(trade.exitReason).toBe('stop_loss');
    expect(Number(trade.exitPrice)).toBeCloseTo(108, 6);
    expect(Number(trade.netPnl)).toBeGreaterThan(0);
  });

  it('stop-loss fires intrabar before take-profit (conservative ordering)', () => {
    // Bar 2 wick spans both SL(95) and TP(115); SL must win.
    const klines = mkKlines([100, 100, 105], 10); // bar2 low=95, high=115
    const strategy: Strategy = ({ i, position }) =>
      !position && i === 1 ? { type: 'ENTER', stopLoss: 95, takeProfit: 115, reason: 't' } : { type: 'HOLD' };
    const result = runBacktest(klines, strategy, { exchange: 'BINANCE', startingCapital: 10_000, slippagePct: 0 });
    expect(result.trades[0]!.exitReason).toBe('stop_loss');
  });
});

describe('computeMetrics', () => {
  it('derives win rate, profit factor and expectancy consistently', () => {
    // Two wins (+100 each), one loss (-50): PF = 200/50 = 4, winRate 2/3, expectancy = 150/3 = 50.
    const result = {
      startingEquity: '1000.00000000',
      finalEquity: '1150.00000000',
      equityCurve: [
        { time: 0, equity: '1000' },
        { time: 1, equity: '1100' },
        { time: 2, equity: '1050' },
        { time: 3, equity: '1150' },
      ],
      trades: [
        { netPnl: '100', returnPct: 10 },
        { netPnl: '-50', returnPct: -5 },
        { netPnl: '100', returnPct: 10 },
      ] as never,
    };
    const m = computeMetrics(result as never);
    expect(m.totalTrades).toBe(3);
    expect(m.wins).toBe(2);
    expect(m.losses).toBe(1);
    expect(m.winRate).toBeCloseTo(2 / 3, 6);
    expect(m.profitFactor).toBeCloseTo(4, 6);
    expect(Number(m.expectancy)).toBeCloseTo(50, 6);
  });

  it('maxDrawdownPct finds the worst peak-to-trough decline', () => {
    // peak 1100 -> trough 1050 = ~4.545%
    const dd = maxDrawdownPct([
      { time: 0, equity: '1000' },
      { time: 1, equity: '1100' },
      { time: 2, equity: '1050' },
      { time: 3, equity: '1200' },
    ]);
    expect(dd).toBeCloseTo((50 / 1100) * 100, 6);
  });
});
