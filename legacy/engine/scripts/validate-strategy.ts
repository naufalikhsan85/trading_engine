/**
 * Walk-forward validation harness (Phase 4 — "prove the edge"). Works for any backtest strategy.
 *
 * Method (guards against overfitting):
 *  1. Fetch ~11 months of 4h klines for a universe of Indodax IDR alts + BTC benchmark.
 *  2. Split the timeline into in-sample (first IS_FRACTION) and out-of-sample (the rest).
 *  3. Grid-search a SMALL parameter set on the in-sample trades (pooled across the universe).
 *  4. Take the single best in-sample config and evaluate it on the UNSEEN out-of-sample trades.
 *  5. Report the go-live gate verdict on the out-of-sample result (PF>1.5, expectancy>0, DD<target,
 *     >=100 trades). A large in-sample → out-of-sample degradation signals overfitting.
 *
 * A FAILED gate is a valid, important result: it means the edge is not proven and must NOT go live.
 *
 * Usage: npx tsx scripts/validate-strategy.ts [dualmom|meanrev] [interval]
 *   e.g. npx tsx scripts/validate-strategy.ts meanrev 1d
 */
import { IndodaxExchange } from '../src/exchange/indodax/indodaxExchange.js';
import { runBacktest, type Strategy } from '../src/backtest/backtest.js';
import type { BacktestResult } from '../src/backtest/backtest.js';
import { poolResults, evaluateGate, DEFAULT_GATE, type PooledMetrics } from '../src/backtest/aggregate.js';
import {
  createDualMomentumStrategy,
  DEFAULT_DUAL_MOMENTUM_CONFIG,
  dualMomentumWarmup,
  type DualMomentumConfig,
} from '../src/strategy/dualMomentum.js';
import {
  createMeanReversionStrategy,
  DEFAULT_MEAN_REVERSION_CONFIG,
  meanReversionWarmup,
  type MeanReversionConfig,
} from '../src/strategy/meanReversion.js';
import type { Kline, KlineInterval } from '../src/shared/types/exchange.js';

const UNIVERSE = ['eth_idr', 'sol_idr', 'bnb_idr', 'xrp_idr', 'ada_idr', 'doge_idr', 'matic_idr', 'link_idr', 'avax_idr', 'dot_idr', 'ltc_idr'];
const BENCHMARK = 'btc_idr';
const INTERVAL = (process.argv[3] ?? '4h') as KlineInterval;
const LIMIT = 2000;
const IS_FRACTION = 0.65;
const MIN_IS_TRADES = 30;

interface StrategySpec<C> {
  name: string;
  grid: C[];
  build: (klines: Kline[], benchmark: Kline[], config: C) => Strategy;
  warmup: (config: C) => number;
  describe: (config: C) => string;
}

function dualMomentumSpec(): StrategySpec<DualMomentumConfig> {
  // Focused on the proven structure (no fixed take-profit, no trailing) + the macro-guard dimension.
  const grid: DualMomentumConfig[] = [];
  for (const momentumLookback of [12, 24])
    for (const atrMultStop of [2, 2.5])
      for (const sidewaysSizeFactor of [0, 0.5])
        for (const macroTrendSmaPeriod of [0, 100, 200])
          grid.push({ ...DEFAULT_DUAL_MOMENTUM_CONFIG, momentumLookback, atrMultStop, atrMultTarget: 0, sidewaysSizeFactor, trailAtrMult: 0, macroTrendSmaPeriod });
  return {
    name: 'dual-momentum',
    grid,
    build: createDualMomentumStrategy,
    warmup: dualMomentumWarmup,
    describe: (c) => `mom=${c.momentumLookback} stop=${c.atrMultStop} sw=${c.sidewaysSizeFactor} macro=${c.macroTrendSmaPeriod}`,
  };
}

function meanReversionSpec(): StrategySpec<MeanReversionConfig> {
  const grid: MeanReversionConfig[] = [];
  for (const rsiOversold of [25, 30, 35])
    for (const atrMultStop of [1.5, 2.5])
      for (const allowBearEntries of [false, true])
        for (const requireBelowLowerBand of [false, true])
          grid.push({ ...DEFAULT_MEAN_REVERSION_CONFIG, rsiOversold, atrMultStop, allowBearEntries, requireBelowLowerBand });
  return {
    name: 'mean-reversion',
    grid,
    build: createMeanReversionStrategy,
    warmup: meanReversionWarmup,
    describe: (c) => `rsiOS=${c.rsiOversold} stop=${c.atrMultStop} bear=${c.allowBearEntries} belowBand=${c.requireBelowLowerBand}`,
  };
}

/** Slices a backtest result to trades entered within [fromTime, toTime) and the matching equity window. */
function sliceResult(result: BacktestResult, fromTime: number, toTime: number): BacktestResult {
  const trades = result.trades.filter((t) => t.entryTime >= fromTime && t.entryTime < toTime);
  const equityCurve = result.equityCurve.filter((e) => e.time >= fromTime && e.time < toTime);
  return {
    trades,
    equityCurve,
    startingEquity: equityCurve[0]?.equity ?? result.startingEquity,
    finalEquity: equityCurve[equityCurve.length - 1]?.equity ?? result.finalEquity,
  };
}

async function main(): Promise<void> {
  const which = (process.argv[2] ?? 'meanrev').toLowerCase();
  const spec: StrategySpec<DualMomentumConfig> | StrategySpec<MeanReversionConfig> =
    which === 'dualmom' ? dualMomentumSpec() : meanReversionSpec();

  const ex = new IndodaxExchange();
  console.log(`Strategy: ${spec.name} | fetching ${UNIVERSE.length} symbols + benchmark (${INTERVAL}, ${LIMIT} candles)...`);
  const benchmark = await ex.getKlines(BENCHMARK, INTERVAL, LIMIT);
  const data: { symbol: string; klines: Kline[] }[] = [];
  for (const symbol of UNIVERSE) data.push({ symbol, klines: await ex.getKlines(symbol, INTERVAL, LIMIT) });

  const splitTime = benchmark[Math.floor(benchmark.length * IS_FRACTION)]!.openTime;
  console.log(`Split @ ${new Date(splitTime).toISOString().slice(0, 10)} — in-sample before, out-of-sample after (${spec.grid.length} configs)\n`);

  const runConfig = (config: DualMomentumConfig | MeanReversionConfig): BacktestResult[] => {
    const warmup = spec.warmup(config as never);
    return data.map((d) =>
      runBacktest(d.klines, spec.build(d.klines, benchmark, config as never), {
        exchange: 'INDODAX',
        startingCapital: 10_000,
        slippagePct: 0.0005,
        warmupBars: warmup,
      }),
    );
  };
  const isPoolOf = (results: BacktestResult[]): PooledMetrics =>
    poolResults(results.map((r, i) => ({ symbol: data[i]!.symbol, result: sliceResult(r, 0, splitTime) })));

  let best: { config: DualMomentumConfig | MeanReversionConfig; results: BacktestResult[]; isPf: number } | null = null;
  let bestValid = false;

  for (const config of spec.grid) {
    const results = runConfig(config);
    const isPool = isPoolOf(results);
    const pf = isPool.profitFactor ?? 0;
    const exp = Number(isPool.expectancy);
    const valid = isPool.totalTrades >= MIN_IS_TRADES && exp > 0;
    const better = valid && !bestValid ? true : valid === bestValid && pf > (best?.isPf ?? -Infinity);
    if (best === null || better) {
      best = { config, results, isPf: pf };
      bestValid = valid;
    }
  }

  if (!bestValid) {
    console.log('⚠️  No in-sample config reached positive expectancy with enough trades — even before the');
    console.log('    out-of-sample test, the signal does not work. Reporting the least-bad config below.\n');
  }

  const { config, results } = best!;
  const isPool = isPoolOf(results);
  const oosPool = poolResults(results.map((r, i) => ({ symbol: data[i]!.symbol, result: sliceResult(r, splitTime, Infinity) })));

  console.log('=== Best in-sample config ===');
  console.log(`  ${spec.describe(config as never)}`);
  const fmt = (label: string, p: PooledMetrics): void =>
    console.log(`  ${label.padEnd(4)}: trades ${p.totalTrades}, PF ${(p.profitFactor ?? Infinity).toFixed(2)}, win ${(p.winRate * 100).toFixed(1)}%, expectancy ${p.expectancy}, worstDD ${p.worstMaxDrawdownPct.toFixed(1)}%`);
  console.log('\n=== In-sample vs Out-of-sample (pooled across universe) ===');
  fmt('IS', isPool);
  fmt('OOS', oosPool);

  console.log('\n=== GO-LIVE GATE (evaluated on OUT-OF-SAMPLE) ===');
  const gate = evaluateGate(oosPool, DEFAULT_GATE);
  for (const c of gate.checks) {
    console.log(`  [${c.passed ? 'PASS' : 'FAIL'}] ${c.name.padEnd(20)} actual ${c.actual.padEnd(14)} required ${c.required}`);
  }
  console.log(`\n  VERDICT: ${gate.passed ? '✅ EDGE PROVEN out-of-sample — eligible to proceed toward live wiring' : '❌ EDGE NOT PROVEN out-of-sample — do NOT go live; refine signal/params or accept no edge'}`);
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error('Validation failed:', err);
  process.exit(1);
});
