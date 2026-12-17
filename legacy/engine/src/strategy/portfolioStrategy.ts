import { Decimal } from 'decimal.js';
import type { Kline } from '../shared/types/exchange.js';
import { atr, candles, closes, ema, sma } from '../indicator/indicators.js';
import { regimeSeries, type Regime, type RegimeConfig, DEFAULT_REGIME_CONFIG } from './regime.js';
import { relativeStrength, timeSeriesMomentum } from './signals.js';

/**
 * Signal & selection parameters for the V2 cross-sectional momentum strategy. SHARED by the backtest
 * (`portfolioBacktest.ts`) and the live executor so the bot trades exactly what was validated — there
 * is a single source of truth for "what to hold".
 */
export interface StrategySignalConfig {
  topK: number;
  momentumLookback: number;
  emaTrendPeriod: number;
  atrPeriod: number;
  atrMultStop: number;
  macroTrendSmaPeriod: number;
  minRelativeStrength: number;
  volumeConfirm: boolean;
  volumeSmaPeriod: number;
  breakoutConfirm: boolean;
  breakoutLookback: number;
  allowSideways: boolean;
  regimeConfig?: RegimeConfig;
}

export interface SymbolSignals {
  symbol: string;
  klines: Kline[];
  timeToIdx: Map<number, number>;
  rs: (number | null)[];
  mom: (number | null)[];
  ema: (number | null)[];
  atr: (number | null)[];
  volSma: (number | null)[];
  donchianHigh: (number | null)[];
}

/** Precomputes all causal signal series for one symbol vs the benchmark. */
export function buildSignals(symbol: string, klines: Kline[], benchmark: Kline[], cfg: StrategySignalConfig): SymbolSignals {
  const close = closes(klines);
  const volSma = cfg.volumeConfirm ? sma(klines.map((k) => Number(k.volume)), cfg.volumeSmaPeriod) : [];
  const donchianHigh: (number | null)[] = klines.map((_, i) => {
    if (!cfg.breakoutConfirm || i < cfg.breakoutLookback) return null;
    let hi = -Infinity;
    for (let j = i - cfg.breakoutLookback; j < i; j++) hi = Math.max(hi, Number(klines[j]!.high));
    return hi;
  });
  return {
    symbol,
    klines,
    timeToIdx: new Map(klines.map((k, i) => [k.openTime, i])),
    rs: relativeStrength(klines, benchmark, cfg.momentumLookback),
    mom: timeSeriesMomentum(klines, cfg.momentumLookback),
    ema: ema(close, cfg.emaTrendPeriod),
    atr: atr(candles(klines), cfg.atrPeriod),
    volSma,
    donchianHigh,
  };
}

export interface SymbolEligibility {
  symbol: string;
  rs: number;
  close: number;
  atr: number;
  /** Initial ATR stop level for an entry at this bar (close - atrMultStop * ATR). */
  stopLevel: number;
}

/** Evaluates one symbol at one bar index against all entry filters; returns its rank info or null. */
export function evalEligibility(s: SymbolSignals, idx: number, cfg: StrategySignalConfig): SymbolEligibility | null {
  const rs = s.rs[idx] ?? null;
  const mom = s.mom[idx] ?? null;
  const emaVal = s.ema[idx] ?? null;
  const a = s.atr[idx] ?? null;
  const kline = s.klines[idx];
  if (rs === null || mom === null || emaVal === null || a === null || a <= 0 || !kline) return null;
  const close = Number(kline.close);
  if (mom <= 0 || close <= emaVal || rs < cfg.minRelativeStrength) return null;
  if (cfg.volumeConfirm) {
    const vs = s.volSma[idx] ?? null;
    if (vs === null || Number(kline.volume) <= vs) return null;
  }
  if (cfg.breakoutConfirm) {
    const dh = s.donchianHigh[idx] ?? null;
    if (dh === null || close <= dh) return null;
  }
  return {
    symbol: s.symbol,
    rs,
    close,
    atr: a,
    stopLevel: new Decimal(close).sub(new Decimal(a).mul(cfg.atrMultStop)).toNumber(),
  };
}

/** True if the benchmark close is above its macro SMA at idx (or the macro guard is disabled). */
export function macroOkAt(benchClose: number[], benchMacroSma: (number | null)[] | null, idx: number): boolean {
  if (!benchMacroSma) return true;
  const s = benchMacroSma[idx] ?? null;
  return s !== null && (benchClose[idx] ?? 0) > s;
}

/** Whether the regime+macro permit holding positions at this bar. */
export function isTradeable(regime: Regime | null, macroOk: boolean, allowSideways: boolean): boolean {
  return macroOk && (regime === 'BULL' || (allowSideways && regime === 'SIDEWAYS'));
}

export interface PortfolioTarget {
  /** Regime+macro allow holding right now. If false, the live executor should go all-cash. */
  tradeable: boolean;
  regime: Regime | null;
  /** All eligible symbols, strongest relative-strength first. */
  ranked: SymbolEligibility[];
  /** The symbols that should be held now (top-K of `ranked`). */
  topK: string[];
}

/**
 * Decides the target portfolio at the LATEST bar of the supplied (daily) klines — used by the live
 * executor each day. Uses exactly the same signals/filters/ranking as the backtest.
 */
export function decidePortfolioTarget(
  universe: { symbol: string; klines: Kline[] }[],
  benchmark: Kline[],
  cfg: StrategySignalConfig,
): PortfolioTarget {
  const regimeCfg = cfg.regimeConfig ?? DEFAULT_REGIME_CONFIG;
  const regimes = regimeSeries(benchmark, regimeCfg);
  const benchClose = closes(benchmark);
  const benchMacroSma = cfg.macroTrendSmaPeriod > 0 ? sma(benchClose, cfg.macroTrendSmaPeriod) : null;
  const bi = benchmark.length - 1;
  const regime = regimes[bi] ?? null;
  const tradeable = isTradeable(regime, macroOkAt(benchClose, benchMacroSma, bi), cfg.allowSideways);

  const ranked: SymbolEligibility[] = [];
  if (tradeable) {
    for (const u of universe) {
      const s = buildSignals(u.symbol, u.klines, benchmark, cfg);
      const idx = u.klines.length - 1;
      const e = evalEligibility(s, idx, cfg);
      if (e) ranked.push(e);
    }
    ranked.sort((a, b) => b.rs - a.rs);
  }
  return { tradeable, regime, ranked, topK: ranked.slice(0, cfg.topK).map((e) => e.symbol) };
}
