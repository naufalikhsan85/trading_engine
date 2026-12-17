/**
 * Compares AOH Strategy V2 (cross-sectional top-K rotation, shared capital, full deployment in BULL)
 * against the V1 baseline (independent per-symbol accounts, ~5% deployed). Tests the core V2
 * hypothesis: does deploying capital efficiently raise return WITHOUT wrecking the return/drawdown
 * ratio? Reports Calmar (return ÷ maxDD) — the metric that actually matters for the user's target.
 *
 * Usage: npx tsx scripts/compare-v2.ts [interval]
 */
import { IndodaxExchange } from '../src/exchange/indodax/indodaxExchange.js';
import { runPortfolioBacktest, DEFAULT_PORTFOLIO_CONFIG } from '../src/backtest/portfolioBacktest.js';
import { computeMetrics, maxDrawdownPct } from '../src/backtest/metrics.js';
import type { BacktestResult } from '../src/backtest/backtest.js';
import type { Kline, KlineInterval } from '../src/shared/types/exchange.js';

const UNIVERSE = ['eth_idr', 'sol_idr', 'bnb_idr', 'xrp_idr', 'ada_idr', 'doge_idr', 'matic_idr', 'link_idr', 'avax_idr', 'dot_idr', 'ltc_idr'];

function sliceByTime(r: BacktestResult, from: number): BacktestResult {
  const trades = r.trades.filter((t) => t.entryTime >= from);
  const equityCurve = r.equityCurve.filter((e) => e.time >= from);
  return { trades, equityCurve, startingEquity: equityCurve[0]?.equity ?? r.startingEquity, finalEquity: equityCurve.at(-1)?.equity ?? r.finalEquity };
}

async function main(): Promise<void> {
  const interval = (process.argv[2] ?? '1d') as KlineInterval;
  const ex = new IndodaxExchange();
  const bench = await ex.getKlines('btc_idr', interval, 2000);
  const data: { symbol: string; klines: Kline[] }[] = [];
  for (const s of UNIVERSE) data.push({ symbol: s, klines: await ex.getKlines(s, interval, 2000) });
  const n = bench.length;
  const oosStart = bench[Math.floor(n * 0.65)]!.openTime;
  const years = (bench.at(-1)!.openTime - bench[0]!.openTime) / (365.25 * 86400000);
  const yearsOos = (bench.at(-1)!.openTime - oosStart) / (365.25 * 86400000);
  const ann = (retPct: number, y: number): number => (Math.pow(1 + retPct / 100, 1 / y) - 1) * 100;

  console.log(`AOH Strategy V2 — cross-sectional top-K rotation (${interval}, ${years.toFixed(1)}y, OOS ${yearsOos.toFixed(1)}y). Fees+slippage included.\n`);
  console.log('config                         | FULL return / maxDD / ann% | OOS return / maxDD / ann% | trades');

  // [topK, exposure, ddBreaker(0=off), volumeConfirm, breakoutConfirm]
  const scenarios: [number, number, number, boolean, boolean][] = [
    [3, 0.6, 0.10, false, false],
    [3, 0.4, 0.08, false, false],
    [3, 0.2, 0.06, false, false],
    [3, 0.6, 0.10, true, false],   // + volume confirmation
    [3, 0.6, 0.10, false, true],   // + breakout confirmation
    [3, 0.6, 0.10, true, true],    // + both
  ];
  for (const [topK, targetExposure, ddb, volumeConfirm, breakoutConfirm] of scenarios) {
    const cfg = { ...DEFAULT_PORTFOLIO_CONFIG, topK, targetExposure, atrMultStop: 2, momentumLookback: 12, macroTrendSmaPeriod: 100, slippagePct: 0.001, maxPortfolioDrawdownPct: ddb, drawdownCooldownBars: 15, volumeConfirm, breakoutConfirm };
    const r = runPortfolioBacktest(data, bench, cfg);
    const m = computeMetrics(r);
    const oos = sliceByTime(r, oosStart);
    const oosRet = (Number(oos.finalEquity) / Number(oos.startingEquity) - 1) * 100;
    const oosDD = maxDrawdownPct(oos.equityCurve);
    const conf = `${volumeConfirm ? 'V' : ''}${breakoutConfirm ? 'B' : ''}`;
    const label = `K${topK} exp${targetExposure} ddb${(ddb * 100).toFixed(0)}% ${conf || '-'}`;
    console.log(`  ${label.padEnd(28)} | ${m.totalReturnPct.toFixed(0).padStart(5)}% / ${m.maxDrawdownPct.toFixed(1).padStart(4)}% / ${ann(m.totalReturnPct, years).toFixed(0)}%/yr | ${oosRet.toFixed(0).padStart(5)}% / ${oosDD.toFixed(1).padStart(4)}% / ${ann(oosRet, yearsOos).toFixed(0)}%/yr | ${m.totalTrades}`);
  }

  console.log('\nBaseline V1 (independent per-symbol, equal-weight) was ~6% FULL / ~3%/yr — capital sat ~95% idle.');
  console.log('Hypothesis: V2 should raise return a lot; watch whether maxDD scales proportionally (ratio stays ~3) or worse (concentration).');
  process.exit(0);
}

main().catch((err: unknown) => { console.error('compare-v2 failed:', err); process.exit(1); });
