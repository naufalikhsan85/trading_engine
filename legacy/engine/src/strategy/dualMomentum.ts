import { Decimal } from 'decimal.js';
import type { Kline } from '../shared/types/exchange.js';
import type { Strategy, StrategyDecision } from '../backtest/backtest.js';
import { atr, candles, closes, sma } from '../indicator/indicators.js';
import { alignRegimeTo, alignSeriesTo, regimeSeries, type RegimeConfig, DEFAULT_REGIME_CONFIG } from './regime.js';
import { aboveEma, relativeStrength, timeSeriesMomentum } from './signals.js';
import { atrLevels } from './sizing.js';

export interface DualMomentumConfig {
  /** Bars used for absolute momentum and relative strength. */
  momentumLookback: number;
  /** Trend filter: require close above this EMA. */
  emaTrendPeriod: number;
  atrPeriod: number;
  atrMultStop: number;
  /** Take-profit distance in ATRs; 0 means no fixed target (let the exit signal/trail decide). */
  atrMultTarget: number;
  /** Trailing-stop distance in ATRs (set at entry, applied as a fixed fraction); 0 disables trailing. */
  trailAtrMult: number;
  /** Fraction of equity risked per trade (e.g. 0.005 = 0.5%). */
  riskPct: number;
  /** Hard cap on position notional as a fraction of equity. */
  maxNotionalFraction: number;
  /** Require relative strength vs BTC at or above this (0 = at least matching the market). */
  minRelativeStrength: number;
  /** Size multiplier in a SIDEWAYS regime; 0 disables sideways entries (BULL-only). */
  sidewaysSizeFactor: number;
  /**
   * Macro-trend guard: only deploy capital while the benchmark (BTC) close is above its SMA of this
   * period; otherwise stay all-cash. A slow, sticky filter that keeps the strategy out of
   * bear-dominated markets (where transient relief-rally BULL bars otherwise cause whipsaw losses).
   * 0 disables the guard.
   */
  macroTrendSmaPeriod: number;
  regimeConfig?: RegimeConfig;
}

export const DEFAULT_DUAL_MOMENTUM_CONFIG: DualMomentumConfig = {
  momentumLookback: 24,
  emaTrendPeriod: 50,
  atrPeriod: 14,
  atrMultStop: 2,
  atrMultTarget: 4,
  trailAtrMult: 0,
  riskPct: 0.005,
  maxNotionalFraction: 0.95,
  minRelativeStrength: 0,
  sidewaysSizeFactor: 0.5,
  // 100-day macro guard: empirically the best balance — raises full-cycle returns AND cuts
  // bear-transition losses (vs 0/50 too loose, 150/200 too laggy). See scripts/robustness.ts.
  macroTrendSmaPeriod: 100,
  regimeConfig: DEFAULT_REGIME_CONFIG,
};

/** Number of warmup bars the strategy needs before it can act. */
export function dualMomentumWarmup(config: DualMomentumConfig): number {
  return Math.max(
    config.momentumLookback,
    config.emaTrendPeriod,
    config.atrPeriod,
    config.macroTrendSmaPeriod,
    (config.regimeConfig ?? DEFAULT_REGIME_CONFIG).smaPeriod,
  );
}

/**
 * Dual-momentum, regime-gated, long-only strategy (backtest-compatible). Enters when the BTC regime
 * permits (BULL full size, SIDEWAYS reduced, BEAR none), the asset itself is trending up (positive
 * absolute momentum AND above its trend EMA) AND it is outperforming BTC (relative strength). Stop and
 * target are ATR-scaled; sizing risks a fixed fraction of equity over the stop distance. Exits when
 * the regime turns BEAR or the asset's momentum/relative-strength thesis breaks (the engine also
 * enforces the ATR stop/target intrabar).
 *
 * All indicator series are precomputed causally from the full inputs and indexed by bar — series[i]
 * depends only on data up to bar i, so there is no lookahead.
 */
export function createDualMomentumStrategy(
  symbolKlines: Kline[],
  benchmarkKlines: Kline[],
  config: DualMomentumConfig = DEFAULT_DUAL_MOMENTUM_CONFIG,
): Strategy {
  const regimeCfg = config.regimeConfig ?? DEFAULT_REGIME_CONFIG;
  const regime = alignRegimeTo(symbolKlines, benchmarkKlines, regimeSeries(benchmarkKlines, regimeCfg));
  const momentum = timeSeriesMomentum(symbolKlines, config.momentumLookback);
  const aboveTrend = aboveEma(symbolKlines, config.emaTrendPeriod);
  const rs = relativeStrength(symbolKlines, benchmarkKlines, config.momentumLookback);
  const atrSeq = atr(candles(symbolKlines), config.atrPeriod);

  // Macro-trend guard (benchmark close > its long SMA), aligned to this symbol's bars.
  const benchClose = closes(benchmarkKlines);
  const benchMacroSma = config.macroTrendSmaPeriod > 0 ? sma(benchClose, config.macroTrendSmaPeriod) : null;
  const macroOk = benchMacroSma
    ? alignSeriesTo(
        symbolKlines,
        benchmarkKlines,
        benchmarkKlines.map((k, j) => {
          const s = benchMacroSma[j] ?? null;
          return s === null ? null : Number(k.close) > s;
        }),
      )
    : null;

  return ({ i, candle, position }): StrategyDecision => {
    const reg = regime[i] ?? null;
    const mom = momentum[i] ?? null;
    const above = aboveTrend[i] ?? null;
    const rsv = rs[i] ?? null;
    const a = atrSeq[i] ?? null;

    const macroPass = macroOk === null || macroOk[i] === true;

    if (position) {
      // Exit when the thesis breaks: macro trend lost (go to cash), bear regime, momentum gone,
      // lost the trend, or lost RS leadership.
      if (macroOk !== null && macroOk[i] === false) return { type: 'EXIT', reason: 'macro_off' };
      if (reg === 'BEAR') return { type: 'EXIT', reason: 'regime_bear' };
      if (mom !== null && mom <= 0) return { type: 'EXIT', reason: 'momentum_lost' };
      if (above === false) return { type: 'EXIT', reason: 'below_trend' };
      if (rsv !== null && rsv < config.minRelativeStrength) return { type: 'EXIT', reason: 'rs_lost' };
      return { type: 'HOLD' };
    }

    // Entry gates.
    if (reg === null || mom === null || above === null || rsv === null || a === null || a <= 0) {
      return { type: 'HOLD' };
    }
    if (!macroPass) return { type: 'HOLD' }; // macro guard: stay all-cash below BTC's long SMA
    const regimeFactor = reg === 'BULL' ? 1 : reg === 'SIDEWAYS' ? config.sidewaysSizeFactor : 0;
    if (regimeFactor <= 0) return { type: 'HOLD' }; // BEAR, or sideways disabled
    if (mom <= 0 || above !== true || rsv < config.minRelativeStrength) return { type: 'HOLD' };

    const entry = Number(candle.close);
    const { stopLoss, takeProfit } = atrLevels(entry, a, config.atrMultStop, config.atrMultTarget);
    if (stopLoss <= 0 || stopLoss >= entry) return { type: 'HOLD' };

    // Risk-per-trade as a fraction of equity, expressed for the fraction-based backtest engine:
    //   sizeFraction = riskPct / stopDistanceFraction, capped, scaled by the regime factor.
    const stopDistanceFraction = new Decimal(entry).sub(stopLoss).div(entry);
    const sizeFraction = Decimal.min(
      new Decimal(config.riskPct).div(stopDistanceFraction),
      new Decimal(config.maxNotionalFraction),
    )
      .mul(regimeFactor)
      .toNumber();

    const trailStopPct = config.trailAtrMult > 0 ? (config.trailAtrMult * a) / entry : undefined;

    return {
      type: 'ENTER',
      stopLoss,
      ...(config.atrMultTarget > 0 ? { takeProfit } : {}),
      ...(trailStopPct !== undefined ? { trailStopPct } : {}),
      sizeFraction,
      reason: `dual_momentum_${reg.toLowerCase()}`,
    };
  };
}
