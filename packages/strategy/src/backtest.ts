import { DEFAULT_PARAMS, selectMomentum } from './momentum.js';
import type { MomentumParams } from './momentum.js';

export interface DailySeries {
  /** Day open times (epoch ms), ascending. */
  times: number[];
  closes: number[];
}

export interface BacktestOptions {
  params: MomentumParams;
  benchmark: string;
  /** Rebalance every N days. */
  rebalanceDays: number;
  /** Cost per unit of traded notional (fee + slippage), e.g. 0.004 = 0.4%. */
  costPerTurnover: number;
  /** Skip days before this index so every symbol has had time to build history. */
  startIndex?: number;
  /**
   * Point-in-time liquidity: symbol -> (day open time -> trailing avg quote volume known at that day's close).
   * With `topLiquid`, only the N most liquid symbols (plus the benchmark) are eligible at each rebalance.
   */
  liquidity?: ReadonlyMap<string, ReadonlyMap<number, number>>;
  topLiquid?: number;
}

export interface BacktestResult {
  days: number;
  totalReturn: number;
  cagr: number;
  maxDrawdown: number;
  sharpe: number;
  avgExposure: number;
  avgTurnoverPerRebalance: number;
  equity: number[];
}

const DAY = 86_400_000;

/**
 * Walk-forward on daily closes: decide at close of day i using data up to i, hold to close of i+1.
 * Equal weight over the picks, remainder in cash. Delisted/missing symbols simply have no bar that day.
 */
export function backtestMomentum(series: ReadonlyMap<string, DailySeries>, opts: BacktestOptions): BacktestResult {
  const timeline = [...new Set([...series.values()].flatMap((s) => s.times))].sort((a, b) => a - b);
  const priceAt = new Map<string, Map<number, number>>();
  for (const [sym, s] of series) priceAt.set(sym, new Map(s.times.map((t, i) => [t, s.closes[i] as number])));

  let weights = new Map<string, number>();
  let equity = 1;
  const eq: number[] = [1];
  const rets: number[] = [];
  let exposureSum = 0;
  let turnoverSum = 0;
  let rebalances = 0;
  const start = opts.startIndex ?? opts.params.minHistoryDays;

  for (let i = start; i < timeline.length - 1; i++) {
    const t = timeline[i] as number;
    const tNext = timeline[i + 1] as number;
    let cost = 0;

    if ((i - start) % opts.rebalanceDays === 0) {
      const hist = new Map<string, number[]>();
      for (const [sym, s] of series) {
        const n = s.times.findIndex((x) => x > t);
        const end = n === -1 ? s.times.length : n;
        if (end > 0) hist.set(sym, s.closes.slice(0, end));
      }
      if (opts.liquidity && opts.topLiquid) {
        const ranked = [...hist.keys()]
          .filter((k) => k !== opts.benchmark)
          .map((k) => [k, opts.liquidity?.get(k)?.get(t) ?? 0] as const)
          .sort((a, b) => b[1] - a[1])
          .slice(0, opts.topLiquid)
          .map(([k]) => k);
        const keep = new Set([...ranked, opts.benchmark]);
        for (const k of [...hist.keys()]) if (!keep.has(k)) hist.delete(k);
      }
      const sel = selectMomentum(hist, opts.benchmark, opts.params);
      const next = new Map<string, number>();
      for (const p of sel.picks) next.set(p.symbol, 1 / opts.params.topK);
      let turnover = 0;
      for (const sym of new Set([...weights.keys(), ...next.keys()])) turnover += Math.abs((next.get(sym) ?? 0) - (weights.get(sym) ?? 0));
      cost = turnover * opts.costPerTurnover;
      turnoverSum += turnover;
      rebalances++;
      weights = next;
    }

    let r = 0;
    let exposure = 0;
    for (const [sym, w] of weights) {
      const p0 = priceAt.get(sym)?.get(t);
      const p1 = priceAt.get(sym)?.get(tNext);
      exposure += w;
      if (p0 !== undefined && p1 !== undefined && p0 > 0) r += w * (p1 / p0 - 1);
    }
    r -= cost;
    exposureSum += exposure;
    equity *= 1 + r;
    rets.push(r);
    eq.push(equity);
  }

  const n = rets.length;
  const mean = n ? rets.reduce((a, b) => a + b, 0) / n : 0;
  const sd = n > 1 ? Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
  let peak = 1;
  let maxDd = 0;
  for (const v of eq) {
    peak = Math.max(peak, v);
    maxDd = Math.max(maxDd, 1 - v / peak);
  }
  const years = (n * DAY) / (365 * DAY);
  return {
    days: n,
    totalReturn: equity - 1,
    cagr: years > 0 ? equity ** (1 / years) - 1 : 0,
    maxDrawdown: maxDd,
    sharpe: sd > 0 ? (mean / sd) * Math.sqrt(365) : 0,
    avgExposure: n ? exposureSum / n : 0,
    avgTurnoverPerRebalance: rebalances ? turnoverSum / rebalances : 0,
    equity: eq,
  };
}

export { DEFAULT_PARAMS };
