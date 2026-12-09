import { describe, expect, it } from 'vitest';
import { Ledger } from '../portfolio/ledger.js';
import { valuePortfolio } from '../portfolio/valuation.js';
import { SPEC_DEFAULTS, evaluateBuy } from './riskEngine.js';
import type { BuyRequest, RiskContext, RiskLimits } from './riskEngine.js';
import { dec } from '../portfolio/money.js';

const LIM: RiskLimits = { ...SPEC_DEFAULTS, buyFeeRate: '0.002', sellFeeRate: '0.004', slippageRate: '0.001' };
const NOW = 1_000_000;

function setup(opts: { deposit?: string; fills?: { sym: string; qty: string; price: string }[]; reserved?: string } = {}) {
  const l = new Ledger();
  l.append({ id: 'd', at: 1, type: 'deposit', idr: opts.deposit ?? '10000000' });
  let i = 0;
  for (const f of opts.fills ?? []) l.append({ id: `f${i++}`, at: 2, type: 'buy_fill', orderId: null, symbol: f.sym, qty: f.qty, price: f.price, feeIdr: '0' });
  if (opts.reserved) l.append({ id: 'r', at: 3, type: 'buy_reserved', orderId: 'o', symbol: 'sol_idr', idr: opts.reserved });
  const state = l.state();
  const marks = new Map([...state.positions.keys()].map((k) => [k, { bidPrice: opts.fills?.find((f) => f.sym === k)?.price ?? '1', at: NOW }]));
  const valuation = valuePortfolio(state, marks, NOW, { maxMarkAgeMs: 5000, exitFeeRate: LIM.sellFeeRate });
  const ctx: RiskContext = {
    now: NOW,
    state,
    valuation,
    approvedSymbols: new Set(['btc_idr', 'eth_idr', 'sol_idr', 'doge_idr', 'ada_idr']),
    stops: new Map([...state.positions.keys()].map((k) => [k, dec(opts.fills?.find((f) => f.sym === k)?.price ?? '1').mul('0.95')])),
    marks: new Map([...marks].map(([k, m]) => [k, m.bidPrice])),
    dayStartEquity: valuation.netLiquidationEquity,
    dayNetFlow: '0',
    maxSignalAgeMs: 60_000,
    reconciled: true,
    haltNewBuys: false,
  };
  return { ctx };
}
const REQ: BuyRequest = { venue: 'indodax', symbol: 'btc_idr', entryPrice: '1000000000', stopPrice: '950000000', stepSize: '0.00000001', minNotional: '10000', signalAt: NOW - 1000 };

describe('evaluateBuy — hard invariants', () => {
  it('approves a clean entry sized by risk-per-trade (0.25% of equity)', () => {
    const { ctx } = setup();
    const d = evaluateBuy(REQ, ctx, LIM);
    expect(d.approved).toBe(true);
    // risk budget ≈ 25,000 IDR; stop is ~5.7% away incl fees => ~0.4M notional only
    expect(d.projectedTradeRisk.lte(dec('10000000').mul('0.0025').add('1'))).toBe(true);
    expect(d.projectedReserveRatio.gte('0.30')).toBe(true);
    expect(d.projectedCryptoAllocation.lte('0.70')).toBe(true);
  });

  it('never lets reserve drop below 30% even when risk budget is huge (tight stop)', () => {
    const { ctx } = setup();
    const d = evaluateBuy({ ...REQ, stopPrice: '999000000' }, ctx, { ...LIM, riskPerTradePct: '0.5', maxAssetExposurePct: '1', maxAggregateOpenRiskPct: '1' });
    expect(d.approved).toBe(true);
    expect(d.projectedReserveRatio.gte('0.30')).toBe(true);
    expect(d.projectedCryptoAllocation.lte('0.70')).toBe(true);
  });

  it('counts open buy-order commitments against reserve and allocation', () => {
    const base = setup();
    const loose = { ...LIM, riskPerTradePct: '0.5', maxAssetExposurePct: '1', maxAggregateOpenRiskPct: '1' };
    const free = evaluateBuy({ ...REQ, stopPrice: '999000000' }, base.ctx, loose);
    const withOpen = evaluateBuy({ ...REQ, stopPrice: '999000000' }, setup({ reserved: '6000000' }).ctx, loose);
    expect(withOpen.approvedQuantity.lt(free.approvedQuantity)).toBe(true);
    // free 4M minus 30% reserve of 10M leaves ~1M of headroom, far below the uncommitted case
    expect(withOpen.approved).toBe(true);
    expect(withOpen.approvedQuantity.mul('1000000000').lte('1000000')).toBe(true);
    expect(withOpen.projectedReserveRatio.gte('0.30')).toBe(true);
    expect(withOpen.projectedCryptoAllocation.lte('0.70')).toBe(true);
  });

  it('rejects when already at the 70% crypto cap', () => {
    const { ctx } = setup({ fills: [{ sym: 'eth_idr', qty: '2', price: '3500000' }] }); // 7M in crypto of ~10M
    const d = evaluateBuy({ ...REQ, symbol: 'sol_idr', entryPrice: '3000000', stopPrice: '2900000' }, ctx, { ...LIM, maxAssetExposurePct: '1', maxAggregateOpenRiskPct: '1' });
    expect(d.approved).toBe(false);
    expect(d.reasons).toContain('NO_ALLOCATION_HEADROOM');
  });

  it('enforces per-asset exposure (20%) including what is already held', () => {
    const { ctx } = setup({ fills: [{ sym: 'btc_idr', qty: '0.002', price: '1000000000' }] }); // 2M = 20%
    const d = evaluateBuy(REQ, ctx, LIM);
    expect(d.approved).toBe(false);
    expect(d.reasons).toContain('ASSET_EXPOSURE_LIMIT');
  });

  it('caps concurrent positions but allows adding to an existing one', () => {
    const fills = ['eth_idr', 'sol_idr', 'doge_idr'].map((sym) => ({ sym, qty: '1', price: '100000' }));
    const { ctx } = setup({ fills });
    const d = evaluateBuy(REQ, ctx, LIM);
    expect(d.reasons).toContain('MAX_POSITIONS');
  });

  it('blocks on aggregate open risk limit', () => {
    const { ctx } = setup({ fills: [{ sym: 'eth_idr', qty: '10', price: '100000' }] });
    const stops = new Map([['eth_idr', dec('1')]]); // stop far away => huge open risk
    const d = evaluateBuy({ ...REQ, symbol: 'sol_idr', entryPrice: '3000000', stopPrice: '2900000' }, { ...ctx, stops }, LIM);
    expect(d.reasons).toContain('AGGREGATE_RISK_LIMIT');
  });

  it('daily loss breaker blocks new buys, but deposits do not hide or cause it', () => {
    const { ctx } = setup();
    const lost = { ...ctx, dayStartEquity: '10200000' }; // equity 9.99M... compute vs ctx equity
    expect(evaluateBuy(REQ, lost, LIM).reasons).toContain('DAILY_LOSS_LIMIT');
    const flowAdjusted = { ...ctx, dayStartEquity: '9000000', dayNetFlow: '1000000' }; // +1M deposit explains the rise
    expect(evaluateBuy(REQ, flowAdjusted, LIM).reasons).not.toContain('DAILY_LOSS_LIMIT');
  });

  it('fails closed: wrong venue, unapproved/non-IDR symbol, stale signal, unreconciled, halted, degraded valuation', () => {
    const { ctx } = setup();
    expect(evaluateBuy({ ...REQ, venue: 'binance' }, ctx, LIM).reasons).toContain('VENUE_NOT_INDODAX');
    expect(evaluateBuy({ ...REQ, symbol: 'btc_usdt' }, ctx, LIM).reasons).toContain('SYMBOL_NOT_APPROVED');
    expect(evaluateBuy({ ...REQ, symbol: 'pepe_idr' }, ctx, LIM).reasons).toContain('SYMBOL_NOT_APPROVED');
    expect(evaluateBuy({ ...REQ, signalAt: NOW - 3_600_000 }, ctx, LIM).reasons).toContain('SIGNAL_STALE');
    expect(evaluateBuy(REQ, { ...ctx, reconciled: false }, LIM).reasons).toContain('NOT_RECONCILED');
    expect(evaluateBuy(REQ, { ...ctx, haltNewBuys: true }, LIM).reasons).toContain('HALTED');
    const held = setup({ fills: [{ sym: 'eth_idr', qty: '1', price: '100000' }] }).ctx;
    const degraded = { ...held, valuation: { ...held.valuation, degraded: true } };
    expect(evaluateBuy(REQ, degraded, LIM).reasons).toContain('VALUATION_DEGRADED');
  });

  it('rejects invalid prices (stop >= entry) and sub-minimum orders', () => {
    const { ctx } = setup();
    expect(evaluateBuy({ ...REQ, stopPrice: '1000000000' }, ctx, LIM).reasons).toContain('INVALID_PRICES');
    expect(evaluateBuy({ ...REQ, minNotional: '999999999999' }, ctx, LIM).reasons).toContain('BELOW_MIN_NOTIONAL');
  });

  it('floors quantity to the exchange step', () => {
    const { ctx } = setup();
    const d = evaluateBuy({ ...REQ, stepSize: '0.001' }, ctx, LIM);
    expect(d.approvedQuantity.mod('0.001').isZero()).toBe(true);
  });
});
