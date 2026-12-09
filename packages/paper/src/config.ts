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
