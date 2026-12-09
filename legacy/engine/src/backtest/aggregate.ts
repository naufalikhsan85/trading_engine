import { tradeMetrics, maxDrawdownPct, type TradeMetrics } from './metrics.js';
import type { BacktestResult } from './backtest.js';

export interface SymbolResult {
  symbol: string;
  result: BacktestResult;
}

export interface PooledMetrics extends TradeMetrics {
  symbols: number;
  /** Worst single-symbol max drawdown across the universe (the realistic per-position risk). */
  worstMaxDrawdownPct: number;
  /** Average single-symbol max drawdown. */
  avgMaxDrawdownPct: number;
}

/**
 * Pools trades from independent per-symbol backtests and computes universe-wide trade statistics
 * (profit factor, expectancy, win rate, Sharpe). Pooling many symbols' trades is the standard way to
 * judge whether a signal has predictive power with enough samples for significance. Drawdown is kept
 * per-symbol (worst and average) since equity curves across symbols aren't directly additive here.
 */
export function poolResults(results: SymbolResult[]): PooledMetrics {
  const allTrades = results.flatMap((r) => r.result.trades);
  const base = tradeMetrics(allTrades);

  const dds = results.map((r) => maxDrawdownPct(r.result.equityCurve));
  const worstMaxDrawdownPct = dds.length > 0 ? Math.max(...dds) : 0;
  const avgMaxDrawdownPct = dds.length > 0 ? dds.reduce((s, d) => s + d, 0) / dds.length : 0;

  return { ...base, symbols: results.length, worstMaxDrawdownPct, avgMaxDrawdownPct };
}

export interface GateThresholds {
  minProfitFactor: number;
  minExpectancy: number; // net PnL per trade (currency)
  maxDrawdownPct: number; // applied to worst single-symbol DD
  minTrades: number;
}

export const DEFAULT_GATE: GateThresholds = {
  minProfitFactor: 1.5,
  minExpectancy: 0,
  maxDrawdownPct: 15,
  minTrades: 100,
};

export interface GateResult {
  passed: boolean;
  checks: { name: string; passed: boolean; actual: string; required: string }[];
}

/**
 * Evaluates pooled metrics against the go-live gate (PF>1.5 AND expectancy>0 AND DD<target over
 * ≥N trades). Returns each individual check so a near-miss is transparent. A failed gate is a valid,
 * important outcome — it means the edge is not proven and the strategy must NOT go live.
 */
export function evaluateGate(metrics: PooledMetrics, gate: GateThresholds = DEFAULT_GATE): GateResult {
  const pf = metrics.profitFactor ?? Infinity; // no losses → treat PF as passing
  const expectancy = Number(metrics.expectancy);

  const checks = [
    {
      name: 'Profit factor',
      passed: pf >= gate.minProfitFactor,
      actual: metrics.profitFactor === null ? '∞ (no losses)' : pf.toFixed(3),
      required: `>= ${gate.minProfitFactor}`,
    },
    {
      name: 'Expectancy/trade',
      passed: expectancy > gate.minExpectancy,
      actual: metrics.expectancy,
      required: `> ${gate.minExpectancy}`,
    },
    {
      name: 'Worst max drawdown',
      passed: metrics.worstMaxDrawdownPct <= gate.maxDrawdownPct,
      actual: `${metrics.worstMaxDrawdownPct.toFixed(2)}%`,
      required: `<= ${gate.maxDrawdownPct}%`,
    },
    {
      name: 'Sample size (trades)',
      passed: metrics.totalTrades >= gate.minTrades,
      actual: String(metrics.totalTrades),
      required: `>= ${gate.minTrades}`,
    },
  ];

  return { passed: checks.every((c) => c.passed), checks };
}
