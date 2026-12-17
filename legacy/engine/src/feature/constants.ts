/** Reference values used to normalize raw market metrics into 0-100 scores. */
export const FEATURE_REFERENCES = {
  /** Spread (as a fraction of mid price) considered "fully healthy" -> spreadScore = 100. */
  maxHealthySpreadPct: 0.01,
  /** 24h quote volume in USDT considered "fully liquid" -> volume component = 100 (K1: callers pass
   *  USDT-normalized quote volume, not raw base-coin volume). */
  liquidityVolumeRef: 10_000_000,
  /** Combined orderbook depth (base asset units) considered "fully liquid" -> depth component = 100.
   *  NOTE: depth is still in base units (not yet quote-normalized) — a follow-up calibration item. */
  liquidityDepthRef: 50,
  /** Volatility (high-low / last) considered ideal -> volatilityScore peaks here. */
  idealVolatilityPct: 0.02,
  /** Price change (vs previous snapshot) considered "strong momentum" -> momentumScore saturates. */
  strongMomentumPct: 0.01,
} as const;
