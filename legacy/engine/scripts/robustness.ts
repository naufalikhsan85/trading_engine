/**
 * Robustness battery for the winning dual-momentum (daily, BULL-only, no fixed take-profit) edge,
 * BEFORE trusting it enough to wire into the live engine. Four independent checks:
 *   1. Rolling walk-forward — does the edge hold across multiple time windows / market cycles
 *      (re-selecting params on each window's in-sample, evaluating on its out-of-sample)?
 *   2. Per-symbol breadth — is the edge broad-based or driven by 1-2 lucky coins?
 *   3. Cost sensitivity — does it survive higher slippage assumptions?
 *   4. Per-regime — it is long-only, so the honest claim is: PROFIT in BULL, and PROTECT capital
 *      (flat, no bleed) in BEAR/SIDEWAYS. This quantifies that.
 *
 * Usage: npx tsx scripts/robustness.ts
 */
import { IndodaxExchange } from '../src/exchange/indodax/indodaxExchange.js';
import { runBacktest, type BacktestResult } from '../src/backtest/backtest.js';
import { poolResults, type SymbolResult } from '../src/backtest/aggregate.js';
import { tradeMetrics } from '../src/backtest/metrics.js';
import { createDualMomentumStrategy, DEFAULT_DUAL_MOMENTUM_CONFIG, dualMomentumWarmup, type DualMomentumConfig } from '../src/strategy/dualMomentum.js';
import { regimeSeries, type Regime } from '../src/strategy/regime.js';
import type { Kline } from '../src/shared/types/exchange.js';

const UNIVERSE = ['eth_idr', 'sol_idr', 'bnb_idr', 'xrp_idr', 'ada_idr', 'doge_idr', 'matic_idr', 'link_idr', 'avax_idr', 'dot_idr', 'ltc_idr'];
const INTERVAL = '1d' as const;
const LIMIT = 2000;

// Principled config: BULL-only + no fixed take-profit are thesis choices (momentum trades confirmed
// uptrends and never caps winners); mom=12 / stop=2.5 are mid-grid. Used for checks 2-4.
const WINNING: DualMomentumConfig = {
  ...DEFAULT_DUAL_MOMENTUM_CONFIG,
  momentumLookback: 12,
  atrMultStop: 2.5,
  atrMultTarget: 0,
  sidewaysSizeFactor: 0,
  trailAtrMult: 0,
  macroTrendSmaPeriod: 100, // macro-trend guard: only long while BTC > 100-day SMA (best balance)
};

// Grid for the rolling walk-forward selection (no OOS peeking — selection is in-sample per window).
function grid(): DualMomentumConfig[] {
  const g: DualMomentumConfig[] = [];
  for (const momentumLookback of [12, 24])
    for (const atrMultStop of [2, 2.5])
      for (const sidewaysSizeFactor of [0, 0.5])
        for (const macroTrendSmaPeriod of [0, 100, 200])
          g.push({ ...DEFAULT_DUAL_MOMENTUM_CONFIG, momentumLookback, atrMultStop, atrMultTarget: 0, sidewaysSizeFactor, trailAtrMult: 0, macroTrendSmaPeriod });
  return g;
}

function sliceByTime(r: BacktestResult, a: number, b: number): BacktestResult {
  return {
    trades: r.trades.filter((t) => t.entryTime >= a && t.entryTime < b),
    equityCurve: r.equityCurve.filter((e) => e.time >= a && e.time < b),
    startingEquity: r.startingEquity,
    finalEquity: r.finalEquity,
  };
}

function runAll(data: { symbol: string; klines: Kline[] }[], bench: Kline[], cfg: DualMomentumConfig, slip = 0.0005): BacktestResult[] {
  return data.map((d) => runBacktest(d.klines, createDualMomentumStrategy(d.klines, bench, cfg), { exchange: 'INDODAX', startingCapital: 10_000, slippagePct: slip, warmupBars: dualMomentumWarmup(cfg) }));
}
const pfStr = (pf: number | null): string => (pf === null ? '∞' : pf.toFixed(2));

async function main(): Promise<void> {
  const ex = new IndodaxExchange();
  const bench = await ex.getKlines('btc_idr', INTERVAL, LIMIT);
  const data: { symbol: string; klines: Kline[] }[] = [];
  for (const s of UNIVERSE) data.push({ symbol: s, klines: await ex.getKlines(s, INTERVAL, LIMIT) });
  const n = bench.length;

  // ---- 1. Rolling (expanding-window) walk-forward ----
  console.log('=== 1. ROLLING WALK-FORWARD (expanding window; re-selects params per window) ===');
  const regBench = regimeSeries(bench);
  const folds = [0.5, 0.625, 0.75, 0.875, 1.0];
  for (let f = 0; f < folds.length - 1; f++) {
    const isEnd = bench[Math.floor(n * folds[f]!)]!.openTime;
    const oosEnd = bench[Math.min(Math.floor(n * folds[f + 1]!), n - 1)]!.openTime;
    let best: { results: BacktestResult[]; pf: number } | null = null;
    for (const cfg of grid()) {
      const res = runAll(data, bench, cfg);
      const isPool = poolResults(res.map((r, i) => ({ symbol: data[i]!.symbol, result: sliceByTime(r, 0, isEnd) })));
      const pf = isPool.profitFactor ?? 0;
      if (isPool.totalTrades >= 30 && Number(isPool.expectancy) > 0 && (best === null || pf > best.pf)) best = { results: res, pf };
    }
    if (!best) { console.log(`  fold ${f + 1}: no valid in-sample config`); continue; }
    const oos = poolResults(best.results.map((r, i) => ({ symbol: data[i]!.symbol, result: sliceByTime(r, isEnd, oosEnd) })));
    const regMix = regBench.filter((rg, i) => bench[i]!.openTime >= isEnd && bench[i]!.openTime < oosEnd && rg).reduce((a, rg) => { a[rg!] = (a[rg!] ?? 0) + 1; return a; }, {} as Record<Regime, number>);
    console.log(`  fold ${f + 1} OOS ${new Date(isEnd).toISOString().slice(0, 7)}→${new Date(oosEnd).toISOString().slice(0, 7)}: PF ${pfStr(oos.profitFactor)}, ${oos.totalTrades}tr, exp ${oos.expectancy}, regime ${JSON.stringify(regMix)}`);
  }

  // ---- 2. Per-symbol breadth (winning config, full period) ----
  console.log('\n=== 2. PER-SYMBOL BREADTH (winning config, full period) ===');
  const full = runAll(data, bench, WINNING);
  let positive = 0;
  full.forEach((r, i) => {
    const m = tradeMetrics(r.trades);
    if (Number(m.netProfit) > 0) positive++;
    console.log(`  ${data[i]!.symbol.padEnd(11)} trades ${String(m.totalTrades).padStart(3)}, PF ${pfStr(m.profitFactor)}, net ${Number(m.netProfit).toFixed(0)}`);
  });
  console.log(`  → ${positive}/${UNIVERSE.length} symbols net-positive`);

  // ---- 3. Cost sensitivity (winning config, OOS 35%) ----
  console.log('\n=== 3. COST SENSITIVITY (winning config, out-of-sample 35%) ===');
  const splitOos = bench[Math.floor(n * 0.65)]!.openTime;
  for (const slip of [0.0005, 0.001, 0.002, 0.003]) {
    const res = runAll(data, bench, WINNING, slip);
    const oos = poolResults(res.map((r, i) => ({ symbol: data[i]!.symbol, result: sliceByTime(r, splitOos, Infinity) })));
    console.log(`  slippage ${(slip * 100).toFixed(2)}%: PF ${pfStr(oos.profitFactor)}, exp ${oos.expectancy}, ${oos.totalTrades}tr`);
  }

  // ---- 4. Per-regime (winning config, full period) ----
  console.log('\n=== 4. PER-REGIME (long-only: profit in BULL, protect in BEAR/SIDEWAYS) ===');
  const regimeAt = (t: number): Regime | null => {
    let lo = 0, hi = bench.length - 1, idx = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (bench[mid]!.openTime <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
    return idx >= 0 ? regBench[idx] ?? null : null;
  };
  const byRegime: Record<string, { trades: typeof full[number]['trades'] }> = { BULL: { trades: [] }, BEAR: { trades: [] }, SIDEWAYS: { trades: [] }, UNKNOWN: { trades: [] } };
  for (const r of full) for (const t of r.trades) (byRegime[regimeAt(t.entryTime) ?? 'UNKNOWN']!).trades.push(t);
  const regimeBarCounts = regBench.filter((x) => x).reduce((a, x) => { a[x!] = (a[x!] ?? 0) + 1; return a; }, {} as Record<Regime, number>);
  for (const reg of ['BULL', 'SIDEWAYS', 'BEAR'] as const) {
    const m = tradeMetrics(byRegime[reg]!.trades);
    console.log(`  ${reg.padEnd(9)} bars ${String(regimeBarCounts[reg] ?? 0).padStart(4)} | entries ${String(m.totalTrades).padStart(3)}, PF ${pfStr(m.profitFactor)}, net ${Number(m.netProfit).toFixed(0)}, exp ${m.expectancy}`);
  }
  console.log('  (BULL = where profit is made; BEAR/SIDEWAYS = few/no entries → capital protected, not bleeding)');
  process.exit(0);
}

main().catch((err: unknown) => { console.error('Robustness run failed:', err); process.exit(1); });
