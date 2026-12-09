import { pctReturn, realizedVol, sma } from './features.js';

export interface MomentumParams {
  lookbackDays: number;
  topK: number;
  /** Absolute filter: only hold assets whose own lookback return exceeds this. */
  minReturn: number;
  /** Regime filter: hold nothing unless the benchmark closes above its SMA of this many days. */
  regimeSmaDays: number;
  minHistoryDays: number;
  volDays: number;
}

export const DEFAULT_PARAMS: MomentumParams = {
  lookbackDays: 30,
  topK: 5,
  minReturn: 0,
  regimeSmaDays: 100,
  minHistoryDays: 120,
  volDays: 30,
};

export interface Pick {
  symbol: string;
  score: number;
  vol: number | null;
}

export interface MomentumResult {
  regimeOn: boolean;
  picks: Pick[];
  reason: string;
}

/**
 * Cross-sectional dual momentum on daily closes: relative (rank by lookback return, top K) plus
 * absolute (own return > minReturn) plus a benchmark regime filter. Returns target membership only;
 * sizing and risk belong to the executor.
 */
export function selectMomentum(
  closesBySymbol: ReadonlyMap<string, readonly number[]>,
  benchmark: string,
  params: MomentumParams = DEFAULT_PARAMS,
): MomentumResult {
  const bench = closesBySymbol.get(benchmark);
  const benchSma = bench ? sma(bench, params.regimeSmaDays) : null;
  const benchLast = bench?.[bench.length - 1];
  if (!bench || benchSma === null || benchLast === undefined) {
    return { regimeOn: false, picks: [], reason: `benchmark ${benchmark} lacks ${params.regimeSmaDays}d history` };
  }
  if (benchLast <= benchSma) return { regimeOn: false, picks: [], reason: 'benchmark below regime SMA' };

  const picks: Pick[] = [];
  for (const [symbol, closes] of closesBySymbol) {
    if (closes.length < params.minHistoryDays) continue;
    const score = pctReturn(closes, params.lookbackDays);
    if (score === null || score <= params.minReturn) continue;
    picks.push({ symbol, score, vol: realizedVol(closes, params.volDays) });
  }
  picks.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
  return { regimeOn: true, picks: picks.slice(0, params.topK), reason: picks.length ? 'ok' : 'no asset passes the filters' };
}
