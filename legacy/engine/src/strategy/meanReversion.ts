import { Decimal } from 'decimal.js';
import type { Kline } from '../shared/types/exchange.js';
import type { Strategy, StrategyDecision } from '../backtest/backtest.js';
import { atr, bollinger, candles, closes, rsi } from '../indicator/indicators.js';
import { alignRegimeTo, regimeSeries, type RegimeConfig, DEFAULT_REGIME_CONFIG } from './regime.js';
import { atrLevels } from './sizing.js';

export interface MeanReversionConfig {
  rsiPeriod: number;
  /** Enter when RSI drops below this (oversold). */
  rsiOversold: number;
  /** Exit when RSI recovers above this (reverted toward the mean). */
  rsiExit: number;
  bollingerPeriod: number;
  bollingerMult: number;
  /** Also require the close to be below the lower Bollinger band (extra stretch confirmation). */
  requireBelowLowerBand: boolean;
  atrPeriod: number;
  atrMultStop: number;
  /** Fallback ATR target multiple when the mean is not above entry. */
  atrMultTarget: number;
  riskPct: number;
  maxNotionalFraction: number;
  /** Allow entries while BTC regime is BEAR (catching falling knives — usually off). */
  allowBearEntries: boolean;
  regimeConfig?: RegimeConfig;
}

export const DEFAULT_MEAN_REVERSION_CONFIG: MeanReversionConfig = {
  rsiPeriod: 14,
  rsiOversold: 30,
  rsiExit: 55,
  bollingerPeriod: 20,
  bollingerMult: 2,
  requireBelowLowerBand: true,
  atrPeriod: 14,
  atrMultStop: 2,
  atrMultTarget: 3,
  riskPct: 0.005,
  maxNotionalFraction: 0.95,
  allowBearEntries: false,
  regimeConfig: DEFAULT_REGIME_CONFIG,
};

export function meanReversionWarmup(config: MeanReversionConfig): number {
  return Math.max(
    config.rsiPeriod + 1,
    config.bollingerPeriod,
    config.atrPeriod,
    (config.regimeConfig ?? DEFAULT_REGIME_CONFIG).smaPeriod,
  );
}

/**
 * Mean-reversion, long-only strategy (backtest-compatible). Buys oversold dips (RSI below threshold,
 * optionally stretched below the lower Bollinger band) and exits when price reverts toward its mean
 * (RSI recovers, or the ATR target/Bollinger middle is reached). Unlike momentum, it avoids BEAR
 * regimes (don't catch a falling knife) and favors SIDEWAYS/BULL chop. The engine enforces the ATR
 * stop/target intrabar. All series are causal (no lookahead).
 */
export function createMeanReversionStrategy(
  symbolKlines: Kline[],
  benchmarkKlines: Kline[],
  config: MeanReversionConfig = DEFAULT_MEAN_REVERSION_CONFIG,
): Strategy {
  const regimeCfg = config.regimeConfig ?? DEFAULT_REGIME_CONFIG;
  const regime = alignRegimeTo(symbolKlines, benchmarkKlines, regimeSeries(benchmarkKlines, regimeCfg));
  const closeSeq = closes(symbolKlines);
  const rsiSeq = rsi(closeSeq, config.rsiPeriod);
  const bands = bollinger(closeSeq, config.bollingerPeriod, config.bollingerMult);
  const atrSeq = atr(candles(symbolKlines), config.atrPeriod);

  return ({ i, candle, position }): StrategyDecision => {
    const reg = regime[i] ?? null;
    const r = rsiSeq[i] ?? null;

    if (position) {
      if (reg === 'BEAR') return { type: 'EXIT', reason: 'regime_bear' };
      if (r !== null && r > config.rsiExit) return { type: 'EXIT', reason: 'rsi_reverted' };
      return { type: 'HOLD' };
    }

    const band = bands[i] ?? null;
    const a = atrSeq[i] ?? null;
    if (reg === null || r === null || band === null || a === null || a <= 0) return { type: 'HOLD' };
    if (reg === 'BEAR' && !config.allowBearEntries) return { type: 'HOLD' };
    if (r >= config.rsiOversold) return { type: 'HOLD' };

    const entry = Number(candle.close);
    if (config.requireBelowLowerBand && entry >= band.lower) return { type: 'HOLD' };

    const { stopLoss } = atrLevels(entry, a, config.atrMultStop, config.atrMultTarget);
    if (stopLoss <= 0 || stopLoss >= entry) return { type: 'HOLD' };
    // Target the mean (Bollinger middle) when it's above entry; otherwise an ATR-based target.
    const takeProfit = band.middle > entry ? band.middle : entry + config.atrMultTarget * a;

    const stopDistanceFraction = new Decimal(entry).sub(stopLoss).div(entry);
    const sizeFraction = Decimal.min(
      new Decimal(config.riskPct).div(stopDistanceFraction),
      new Decimal(config.maxNotionalFraction),
    ).toNumber();

    return { type: 'ENTER', stopLoss, takeProfit, sizeFraction, reason: `mean_reversion_${reg.toLowerCase()}` };
  };
}
