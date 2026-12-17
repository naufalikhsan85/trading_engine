import { D, ZERO, dec, floorToStep } from '../portfolio/money.js';
import type { Dec, DecInput } from '../portfolio/money.js';
import type { LedgerState } from '../portfolio/ledger.js';
import type { Valuation } from '../portfolio/valuation.js';

/**
 * Deterministic authorization boundary (spec 4, 8). Fails closed: any doubt rejects a BUY.
 * Defaults mirror config/risk.yaml of the grand plan; they are starting values for testing, not tuned.
 * Fee/slippage rates have NO default — they must come from verified Indodax data or the user.
 */
export interface RiskLimits {
  minIdrReservePct: DecInput; // 0.30
  maxCryptoAllocationPct: DecInput; // 0.70
  riskPerTradePct: DecInput; // 0.0025
  maxAggregateOpenRiskPct: DecInput; // 0.01
  maxAssetExposurePct: DecInput; // 0.20
  maxConcurrentPositions: number; // 3
  dailyLossLimitPct: DecInput; // 0.01
  buyFeeRate: DecInput;
  sellFeeRate: DecInput;
  slippageRate: DecInput;
}

export const SPEC_DEFAULTS = {
  minIdrReservePct: '0.30',
  maxCryptoAllocationPct: '0.70',
  riskPerTradePct: '0.0025',
  maxAggregateOpenRiskPct: '0.01',
  maxAssetExposurePct: '0.20',
  maxConcurrentPositions: 3,
  dailyLossLimitPct: '0.01',
} as const;

export interface BuyRequest {
  /** Must be `indodax`; anything else is rejected. */
  venue: string;
  /** Canonical symbol, e.g. `btc_idr`. Only approved IDR spot symbols pass. */
  symbol: string;
  entryPrice: DecInput;
  stopPrice: DecInput;
  /** Exchange precision / minimums for the symbol (from live metadata, never assumed). */
  stepSize: DecInput;
  minNotional: DecInput;
  /** Epoch ms of the signal; rejected when older than maxSignalAgeMs. */
  signalAt: number;
}

export interface RiskContext {
  now: number;
  state: LedgerState;
  valuation: Valuation;
  approvedSymbols: ReadonlySet<string>;
  /** Current protective stop per held symbol (for aggregate open risk). */
  stops: ReadonlyMap<string, DecInput>;
  /** Conservative mark per held symbol (IDR). */
  marks: ReadonlyMap<string, DecInput>;
  dayStartEquity: DecInput;
  /** Deposits minus withdrawals since day start: capital flows are not trading loss. */
  dayNetFlow: DecInput;
  maxSignalAgeMs: number;
  /** False when balances/orders are not reconciled with the exchange. */
  reconciled: boolean;
  /** Manual kill switch / circuit breaker already tripped elsewhere. */
  haltNewBuys: boolean;
}

export type ReasonCode =
  | 'VENUE_NOT_INDODAX'
  | 'SYMBOL_NOT_APPROVED'
  | 'VALUATION_DEGRADED'
  | 'SIGNAL_STALE'
  | 'NOT_RECONCILED'
  | 'HALTED'
  | 'DAILY_LOSS_LIMIT'
  | 'INVALID_PRICES'
  | 'MAX_POSITIONS'
  | 'AGGREGATE_RISK_LIMIT'
  | 'NO_RESERVE_HEADROOM'
  | 'NO_ALLOCATION_HEADROOM'
  | 'ASSET_EXPOSURE_LIMIT'
  | 'INSUFFICIENT_FREE_CASH'
  | 'BELOW_MIN_NOTIONAL'
  | 'QTY_ROUNDS_TO_ZERO';

export interface RiskDecision {
  approved: boolean;
  reasons: ReasonCode[];
  approvedQuantity: Dec;
  /** IDR to commit for the order: notional + estimated buy fee. */
  commitIdr: Dec;
  projectedReserveRatio: Dec;
  projectedCryptoAllocation: Dec;
  projectedTradeRisk: Dec;
  evaluatedAt: number;
}

const reject = (ctx: RiskContext, reasons: ReasonCode[]): RiskDecision => ({
  approved: false,
  reasons,
  approvedQuantity: ZERO,
  commitIdr: ZERO,
  projectedReserveRatio: ZERO,
  projectedCryptoAllocation: ZERO,
  projectedTradeRisk: ZERO,
  evaluatedAt: ctx.now,
});

/**
 * Evaluates a BUY. The approved quantity is the MINIMUM of every constraint (risk per trade, reserve
 * headroom, allocation headroom, per-asset exposure, free cash), floored to the exchange step.
 * Sells are never gated here (reducing exposure is always allowed).
 */
export function evaluateBuy(req: BuyRequest, ctx: RiskContext, lim: RiskLimits): RiskDecision {
  const reasons: ReasonCode[] = [];
  if (req.venue !== 'indodax') reasons.push('VENUE_NOT_INDODAX');
  if (!req.symbol.endsWith('_idr') || !ctx.approvedSymbols.has(req.symbol)) reasons.push('SYMBOL_NOT_APPROVED');
  if (ctx.valuation.degraded) reasons.push('VALUATION_DEGRADED');
  if (ctx.now - req.signalAt > ctx.maxSignalAgeMs || req.signalAt > ctx.now + 2_000) reasons.push('SIGNAL_STALE');
  if (!ctx.reconciled) reasons.push('NOT_RECONCILED');
  if (ctx.haltNewBuys) reasons.push('HALTED');

  const E = ctx.valuation.netLiquidationEquity;
  const entry = dec(req.entryPrice);
  const stop = dec(req.stopPrice);
  if (E.lte(0) || entry.lte(0) || stop.lte(0) || stop.gte(entry)) reasons.push('INVALID_PRICES');
  if (reasons.includes('INVALID_PRICES') || reasons.includes('VALUATION_DEGRADED')) return reject(ctx, dedupe(reasons));

  const dayStart = dec(ctx.dayStartEquity);
  if (dayStart.gt(0) && dayStart.add(ctx.dayNetFlow).sub(E).div(dayStart).gte(lim.dailyLossLimitPct)) {
    reasons.push('DAILY_LOSS_LIMIT');
  }
  const held = ctx.state.positions.has(req.symbol);
  if (!held && ctx.state.positions.size >= lim.maxConcurrentPositions) reasons.push('MAX_POSITIONS');

  const feeBuy = dec(lim.buyFeeRate);
  const slip = dec(lim.slippageRate);
  const fillPrice = entry.mul(dec(1).add(slip));
  // Per-unit loss if stopped: price drop + round-trip fees + slippage on both legs.
  const perUnitRisk = fillPrice
    .sub(stop)
    .add(fillPrice.mul(feeBuy))
    .add(stop.mul(dec(lim.sellFeeRate)))
    .add(stop.mul(slip));

  // Existing exposure and open risk.
  let aggRisk = ZERO;
  for (const p of ctx.state.positions.values()) {
    const st = ctx.stops.get(p.symbol);
    const mk = ctx.marks.get(p.symbol);
    if (st === undefined || mk === undefined) {
      reasons.push('VALUATION_DEGRADED');
      return reject(ctx, dedupe(reasons));
    }
    aggRisk = aggRisk.add(D.max(dec(mk).sub(st), ZERO).mul(p.qty));
  }
  const heldValue = ctx.state.positions.get(req.symbol)?.qty.mul(ctx.marks.get(req.symbol) ?? 0) ?? ZERO;
  const K = ctx.valuation.cryptoValue;
  const C = ctx.state.committed;

  // Budgets (IDR notional incl. buy fee). Each is the max N allowed by that rule.
  const unit = fillPrice.mul(dec(1).add(feeBuy)); // IDR per base unit incl. fee
  const equityAfterCost = (n: Dec): Dec => E.sub(n.mul(feeBuy)).sub(n.mul(slip)); // conservative E after buying notional n
  // Reserve: freeCash − n(1+fee) ≥ minReserve × E_after(n)  =>  n ≤ (free − r·E) / (1 + fee − r·(fee+slip))
  const r = dec(lim.minIdrReservePct);
  const reserveBudget = ctx.valuation.freeCash
    .sub(r.mul(E))
    .div(dec(1).add(feeBuy).sub(r.mul(feeBuy.add(slip))));
  // Allocation: (K + C + n) ≤ a × E_after(n)  =>  n ≤ (a·E − K − C) / (1 + a·(fee+slip))
  const a = dec(lim.maxCryptoAllocationPct);
  const allocBudget = a.mul(E).sub(K).sub(C).div(dec(1).add(a.mul(feeBuy.add(slip))));
  const assetBudget = dec(lim.maxAssetExposurePct).mul(E).sub(heldValue);
  const cashBudget = ctx.valuation.freeCash.div(dec(1).add(feeBuy));
  const riskBudgetIdr = dec(lim.riskPerTradePct).mul(E).div(perUnitRisk).mul(fillPrice);
  const aggBudgetLeft = dec(lim.maxAggregateOpenRiskPct).mul(E).sub(aggRisk);

  if (reserveBudget.lte(0)) reasons.push('NO_RESERVE_HEADROOM');
  if (allocBudget.lte(0)) reasons.push('NO_ALLOCATION_HEADROOM');
  if (assetBudget.lte(0)) reasons.push('ASSET_EXPOSURE_LIMIT');
  if (cashBudget.lte(0)) reasons.push('INSUFFICIENT_FREE_CASH');
  if (aggBudgetLeft.lte(0)) reasons.push('AGGREGATE_RISK_LIMIT');
  if (reasons.length > 0) return reject(ctx, dedupe(reasons));

  const aggBudgetIdr = aggBudgetLeft.div(perUnitRisk).mul(fillPrice);
  const notional = D.min(reserveBudget, allocBudget, assetBudget, cashBudget, riskBudgetIdr, aggBudgetIdr);
  const qty = floorToStep(notional.div(fillPrice), req.stepSize);
  if (qty.lte(0)) return reject(ctx, ['QTY_ROUNDS_TO_ZERO']);
  const tradeNotional = qty.mul(fillPrice);
  if (tradeNotional.lt(req.minNotional)) return reject(ctx, ['BELOW_MIN_NOTIONAL']);

  const commit = qty.mul(unit);
  const eAfter = equityAfterCost(tradeNotional);
  return {
    approved: true,
    reasons: [],
    approvedQuantity: qty,
    commitIdr: commit,
    projectedReserveRatio: ctx.valuation.freeCash.sub(commit).div(eAfter),
    projectedCryptoAllocation: K.add(C).add(tradeNotional).div(eAfter),
    projectedTradeRisk: qty.mul(perUnitRisk),
    evaluatedAt: ctx.now,
  };
}

const dedupe = <T,>(x: T[]): T[] => [...new Set(x)];
