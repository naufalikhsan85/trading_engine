import { describe, expect, it } from 'vitest';
import { evaluateGate, poolResults, type SymbolResult } from './aggregate.js';
import type { BacktestResult, BacktestTrade } from './backtest.js';

function trade(netPnl: number, returnPct: number): BacktestTrade {
  return {
    entryTime: 0,
    exitTime: 1,
    entryPrice: '100',
    exitPrice: '100',
    quantity: '1',
    grossPnl: String(netPnl),
    fees: '0',
    netPnl: String(netPnl),
    returnPct,
    barsHeld: 1,
    entryReason: 'x',
    exitReason: 'y',
  };
}

function mkResult(trades: BacktestTrade[], equity: number[]): BacktestResult {
  return {
    trades,
    equityCurve: equity.map((e, i) => ({ time: i, equity: String(e) })),
    startingEquity: String(equity[0] ?? 0),
    finalEquity: String(equity[equity.length - 1] ?? 0),
  };
}

describe('poolResults', () => {
  it('pools trades across symbols and reports worst/avg drawdown', () => {
    const results: SymbolResult[] = [
      { symbol: 'A', result: mkResult([trade(100, 10), trade(-50, -5)], [1000, 1100, 1050]) },
      { symbol: 'B', result: mkResult([trade(100, 10)], [1000, 800, 1200]) }, // DD = 20%
    ];
    const m = poolResults(results);
    expect(m.totalTrades).toBe(3);
    expect(m.symbols).toBe(2);
    expect(m.profitFactor).toBeCloseTo(200 / 50, 6);
    expect(m.worstMaxDrawdownPct).toBeCloseTo(20, 6);
    expect(m.avgMaxDrawdownPct).toBeCloseTo((50 / 1100) * 100 / 2 + 10, 1);
  });
});

describe('evaluateGate', () => {
  it('passes only when every threshold is met', () => {
    const results: SymbolResult[] = Array.from({ length: 120 }, (_, i) => ({
      symbol: `S${i}`,
      result: mkResult([trade(i % 3 === 0 ? -30 : 60, i % 3 === 0 ? -3 : 6)], [1000, 980, 1010]),
    }));
    const m = poolResults(results);
    const gate = evaluateGate(m, { minProfitFactor: 1.5, minExpectancy: 0, maxDrawdownPct: 15, minTrades: 100 });
    expect(gate.checks.find((c) => c.name === 'Sample size (trades)')!.passed).toBe(true);
    // 80 wins*60 = 4800 gross profit; 40 losses*30 = 1200 gross loss; PF = 4 -> pass
    expect(gate.checks.find((c) => c.name === 'Profit factor')!.passed).toBe(true);
    expect(gate.passed).toBe(true);
  });

  it('fails the gate when profit factor is below threshold', () => {
    const results: SymbolResult[] = Array.from({ length: 120 }, () => ({
      symbol: 'x',
      result: mkResult([trade(-10, -1)], [1000, 990]),
    }));
    const gate = evaluateGate(poolResults(results));
    expect(gate.passed).toBe(false);
    expect(gate.checks.find((c) => c.name === 'Profit factor')!.passed).toBe(false);
  });
});
