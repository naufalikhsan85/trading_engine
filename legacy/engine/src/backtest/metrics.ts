import { Decimal } from 'decimal.js';
import type { BacktestResult, EquityPoint } from './backtest.js';

/** Metrics derivable from a set of trades alone (no equity curve) — poolable across symbols. */
export interface TradeMetrics {
  totalTrades: number;
  wins: number;
  losses: number;
  winRate: number; // 0..1
  grossProfit: string;
  grossLoss: string; // positive magnitude of losing trades
  profitFactor: number | null; // grossProfit / grossLoss; null if no losses
  netProfit: string;
  expectancy: string; // average net PnL per trade
  avgWin: string;
  avgLoss: string; // signed (negative)
  avgWinLossRatio: number | null;
  sharpe: number | null; // mean/stddev of per-trade return% (not annualized)
}

export interface PerformanceMetrics extends TradeMetrics {
  maxDrawdownPct: number; // worst peak-to-trough decline of equity, as a positive %
  totalReturnPct: number; // final vs starting equity
}

/** Trade-only statistics. Works on a single backtest's trades or a pooled set across many symbols. */
export function tradeMetrics(trades: { netPnl: string; returnPct: number }[]): TradeMetrics {
  const wins = trades.filter((t) => new Decimal(t.netPnl).gt(0));
  const losses = trades.filter((t) => new Decimal(t.netPnl).lt(0));

  const grossProfit = wins.reduce((s, t) => s.add(t.netPnl), new Decimal(0));
  const grossLoss = losses.reduce((s, t) => s.add(new Decimal(t.netPnl).abs()), new Decimal(0));
  const netProfit = trades.reduce((s, t) => s.add(t.netPnl), new Decimal(0));

  const totalTrades = trades.length;
  const winRate = totalTrades > 0 ? wins.length / totalTrades : 0;
  const profitFactor = grossLoss.gt(0) ? grossProfit.div(grossLoss).toNumber() : null;
  const expectancy = totalTrades > 0 ? netProfit.div(totalTrades) : new Decimal(0);
  const avgWin = wins.length > 0 ? grossProfit.div(wins.length) : new Decimal(0);
  const avgLoss = losses.length > 0 ? grossLoss.div(losses.length).negated() : new Decimal(0);
  const avgWinLossRatio = avgLoss.isZero() ? null : avgWin.div(avgLoss.abs()).toNumber();

  return {
    totalTrades,
    wins: wins.length,
    losses: losses.length,
    winRate,
    grossProfit: grossProfit.toFixed(8),
    grossLoss: grossLoss.toFixed(8),
    profitFactor,
    netProfit: netProfit.toFixed(8),
    expectancy: expectancy.toFixed(8),
    avgWin: avgWin.toFixed(8),
    avgLoss: avgLoss.toFixed(8),
    avgWinLossRatio,
    sharpe: tradeSharpe(trades),
  };
}

/** Computes the gate metrics (expectancy, profit factor, win rate, max drawdown, Sharpe) from a backtest. */
export function computeMetrics(result: BacktestResult): PerformanceMetrics {
  return {
    ...tradeMetrics(result.trades),
    maxDrawdownPct: maxDrawdownPct(result.equityCurve),
    totalReturnPct: totalReturnPct(result),
  };
}

/** Worst peak-to-trough decline of the equity curve, as a positive percentage. */
export function maxDrawdownPct(equityCurve: EquityPoint[]): number {
  let peak = new Decimal(0);
  let maxDd = new Decimal(0);
  for (const point of equityCurve) {
    const equity = new Decimal(point.equity);
    if (equity.gt(peak)) peak = equity;
    if (peak.gt(0)) {
      const dd = peak.sub(equity).div(peak);
      if (dd.gt(maxDd)) maxDd = dd;
    }
  }
  return maxDd.mul(100).toNumber();
}

/** Mean / standard deviation of per-trade return%. A quality proxy — not annualized. */
function tradeSharpe(trades: { returnPct: number }[]): number | null {
  if (trades.length < 2) return null;
  const rets = trades.map((t) => t.returnPct);
  const mean = rets.reduce((s, r) => s + r, 0) / rets.length;
  const variance = rets.reduce((s, r) => s + (r - mean) ** 2, 0) / rets.length;
  const sd = Math.sqrt(variance);
  return sd === 0 ? null : mean / sd;
}

function totalReturnPct(result: BacktestResult): number {
  const start = new Decimal(result.startingEquity);
  if (start.lte(0)) return 0;
  return new Decimal(result.finalEquity).sub(start).div(start).mul(100).toNumber();
}
