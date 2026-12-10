import { SPEC_DEFAULTS } from '@algo/executor';
import type { RiskLimits } from '@algo/executor';
import type { V2Params } from '@algo/strategy';

export interface PaperRunConfig {
  benchmark: string;
  v2: Partial<V2Params>;
  limits: RiskLimits;
  approved: ReadonlySet<string>;
  markets: ReadonlyMap<string, { stepSize: string; minNotional: string }>;
  /** Limit price offset vs the book (entry above ask / exit below bid) so orders cross but stay bounded. */
  priceBandRate: number;
  orderTtlMs: number;
  maxBookAgeMs: number;
  maxSignalAgeMs: number;
  maxBarAgeDays: number;
  unknownGraceMs: number;
  restingFillFraction: string;
}

/**
 * Fee rates are the legacy-engine values (buy 0.2111%, sell 0.4211%). They are UNVERIFIED against current
 * Indodax docs: confirm before trusting any paper PnL. Spec rule: never hardcode unverified fees silently.
 */
export const LEGACY_FEES = { buy: '0.002111', sell: '0.004211' } as const;

export function defaultConfig(over: Partial<PaperRunConfig> & Pick<PaperRunConfig, 'approved' | 'markets'>): PaperRunConfig {
  return {
    benchmark: 'btc_idr',
    v2: { topLiquid: 10, topK: 3, momentumLookback: 12, atrMultStop: 2 },
    limits: { ...SPEC_DEFAULTS, buyFeeRate: LEGACY_FEES.buy, sellFeeRate: LEGACY_FEES.sell, slippageRate: '0.001' },
    priceBandRate: 0.001,
    orderTtlMs: 24 * 3_600_000,
    maxBookAgeMs: 120_000,
    maxSignalAgeMs: 36 * 3_600_000,
    maxBarAgeDays: 2,
    unknownGraceMs: 600_000,
    restingFillFraction: '0.5',
    ...over,
  };
}

/**
 * Momentum-vote lane (research 2026-12-10). The strategy sizes each position itself (ATR parity: 0.3% of equity
 * per 2 ATR, at most 5% of equity, up to 10 positions); the risk engine stays the hard guard around it:
 *  - riskPerTradePct 0.6%: the initial stop is 3 ATR below entry, so a full-size position risks ~0.45% plus fees;
 *    the engine only cuts a size the strategy got wrong.
 *  - maxAggregateOpenRiskPct 6%: 10 positions x ~0.45% (trailing stops keep it from growing much beyond).
 *  - maxAssetExposurePct 5% (the strategy's cap), maxConcurrentPositions 10.
 *  - reserve >= 30%, crypto <= 70%, daily loss limit 1% (blocks new entries only): unchanged from the grand plan.
 */
export const VOTE_LIMITS = {
  minIdrReservePct: '0.30',
  maxCryptoAllocationPct: '0.70',
  riskPerTradePct: '0.006',
  maxAggregateOpenRiskPct: '0.06',
  maxAssetExposurePct: '0.05',
  maxConcurrentPositions: 10,
  dailyLossLimitPct: '0.01',
} as const;

export function voteConfig(over: Partial<PaperRunConfig> & Pick<PaperRunConfig, 'approved' | 'markets'>): PaperRunConfig {
  return defaultConfig({
    limits: { ...VOTE_LIMITS, buyFeeRate: LEGACY_FEES.buy, sellFeeRate: LEGACY_FEES.sell, slippageRate: '0.001' },
    ...over,
  });
}
