import { describe, expect, it } from 'vitest';
import { Ledger } from '../portfolio/ledger.js';
import { dec } from '../portfolio/money.js';
import { valuePortfolio } from '../portfolio/valuation.js';
import { SPEC_DEFAULTS, evaluateBuy } from '../risk/riskEngine.js';
import { ExecutionCoordinator } from './coordinator.js';
import { PaperVenue } from './paperVenue.js';
import type { OrderBook, OrderIntent } from './types.js';

const FEE_B = '0.002';
const FEE_S = '0.004';
let clock = 1_000_000;
const now = () => clock;

function world(opts: { idr?: string; book?: OrderBook; restingFraction?: string } = {}) {
  clock = 1_000_000;
  let book: OrderBook = opts.book ?? { symbol: 'eth_idr', bids: [['3990000', '10']], asks: [['4000000', '0.5'], ['4010000', '1']], at: clock };
  const venue = new PaperVenue(
    {
      buyFeeRate: FEE_B,
      sellFeeRate: FEE_S,
      markets: new Map([['eth_idr', { stepSize: '0.0001', minNotional: '10000' }]]),
      now,
      maxBookAgeMs: 10_000,
      restingFillFraction: opts.restingFraction ?? '0.5',
    },
    (s) => (s === book.symbol ? book : null),
    opts.idr ?? '10000000',
  );
  const ledger = new Ledger();
  ledger.append({ id: 'dep', at: 1, type: 'deposit', idr: opts.idr ?? '10000000' });
  const mk = () => new ExecutionCoordinator({ ledger, venue, now, buyFeeRate: FEE_B, unknownGraceMs: 30_000 });
  return { venue, ledger, coord: mk(), mk, setBook: (b: OrderBook) => (book = b) };
}
let n = 0;
const buy = (qty: string, limit: string, extra: Partial<OrderIntent> = {}): OrderIntent => ({
  venue: 'indodax', symbol: 'eth_idr', side: 'buy', type: 'limit', quantity: dec(qty), limitPrice: dec(limit),
  clientOrderId: `c${++n}`, strategyId: 't', expiresAt: clock + 60_000, ...extra,
});
const sell = (qty: string, limit: string): OrderIntent => ({ ...buy(qty, limit), side: 'sell' });

describe('PaperVenue fill model', () => {
  it('marketable buy walks the book (VWAP), partial when depth is short, remainder rests', async () => {
    const w = world();
    const o = await w.venue.placeOrder(buy('1', '4005000'));
    // only the 4,000,000 level crosses 4,005,000 (0.5 qty); 4,010,000 does not
    expect(o.filledQty.toString()).toBe('0.5');
    expect(o.status).toBe('partially_filled');
    expect(o.executedQuote.toString()).toBe('2000000');
    expect(o.feeIdr.toString()).toBe('4000');
  });

  it('a limit just touching the opposite best is not filled by resting logic until it crosses', async () => {
    const w = world();
    const o = await w.venue.placeOrder(buy('0.2', '3990000')); // below best ask: rests
    expect(o.status).toBe('open');
    w.venue.tick(); // book unchanged
    expect((await w.venue.fetchOrder(o.clientOrderId))?.filledQty.toString()).toBe('0');
    w.setBook({ symbol: 'eth_idr', bids: [['3980000', '5']], asks: [['3989000', '0.4']], at: clock });
    w.venue.tick(); // crosses: fraction 0.5 of 0.4 depth = 0.2 allowed, remaining 0.2
    expect((await w.venue.fetchOrder(o.clientOrderId))?.status).toBe('filled');
  });

  it('does not fill against a stale book', async () => {
    const w = world();
    const o = await w.venue.placeOrder(buy('0.2', '3990000'));
    w.setBook({ symbol: 'eth_idr', bids: [], asks: [['3000000', '5']], at: clock });
    clock += 60_000;
    w.venue.tick();
    expect((await w.venue.fetchOrder(o.clientOrderId))?.filledQty.toString()).toBe('0');
  });

  it('rejects bad precision, below-min-notional, insufficient funds; duplicate client id is idempotent', async () => {
    const w = world();
    expect((await w.venue.placeOrder(buy('0.00001', '4000000'))).rejectReason).toBe('quantity_precision');
    expect((await w.venue.placeOrder(buy('0.0001', '1000'))).rejectReason).toBe('below_min_notional');
    expect((await w.venue.placeOrder(buy('100', '4000000'))).rejectReason).toBe('insufficient_idr');
    const a = await w.venue.placeOrder(buy('0.1', '3000000', { clientOrderId: 'dup' }));
    const b = await w.venue.placeOrder(buy('0.1', '3000000', { clientOrderId: 'dup' }));
    expect(b.exchangeOrderId).toBe(a.exchangeOrderId);
    expect((await w.venue.openOrders()).length).toBe(1);
  });

  it('expires resting orders and unlocks funds', async () => {
    const w = world();
    const o = await w.venue.placeOrder(buy('0.2', '3000000', { expiresAt: clock + 1000 }));
    expect((await w.venue.balances()).idrLocked.gt(0)).toBe(true);
    clock += 2000;
    w.setBook({ symbol: 'eth_idr', bids: [], asks: [['9999999', '1']], at: clock });
    w.venue.tick();
    expect((await w.venue.fetchOrder(o.clientOrderId))?.status).toBe('expired');
    expect((await w.venue.balances()).idrLocked.toString()).toBe('0');
  });
});

describe('ExecutionCoordinator lifecycle', () => {
  it('full fill: ledger matches exchange, reservation released, reconciles clean', async () => {
    const w = world();
    const t = await w.coord.submit(buy('0.4', '4000000'));
    expect(t.status).toBe('filled');
    const s = w.ledger.state();
    expect(s.positions.get('eth_idr')?.qty.toString()).toBe('0.4');
    expect(s.committed.toString()).toBe('0');
    expect(s.feesPaid.toString()).toBe('3200');
    const r = await w.coord.reconcile();
    expect(r.mismatches).toEqual([]);
    expect(w.coord.isReconciled()).toBe(true);
  });

  it('partial fill then cancel: only the filled part is booked, rest released, no drift', async () => {
    const w = world();
    const t = await w.coord.submit(buy('1', '4005000'));
    expect(t.status).toBe('partially_filled');
    expect(w.ledger.state().committed.gt(0)).toBe(true);
    expect((await w.coord.reconcile()).ok).toBe(true); // reservation re-based to remainder
    await w.coord.cancel(t.intent.clientOrderId);
    const s = w.ledger.state();
    expect(s.positions.get('eth_idr')?.qty.toString()).toBe('0.5');
    expect(s.committed.toString()).toBe('0');
    expect((await w.coord.reconcile()).ok).toBe(true);
  });

  it('price improvement does not leave a phantom reservation', async () => {
    const w = world();
    await w.coord.submit(buy('0.4', '4100000')); // limit far above ask 4,000,000
    expect(w.ledger.state().committed.toString()).toBe('0');
    expect((await w.coord.reconcile()).ok).toBe(true);
  });

  it('resting order fills later via sync()', async () => {
    const w = world();
    const t = await w.coord.submit(buy('0.2', '3990000'));
    expect(t.state).toBe('open');
    w.setBook({ symbol: 'eth_idr', bids: [['3980000', '5']], asks: [['3989000', '0.4']], at: clock });
    w.venue.tick();
    await w.coord.sync();
    expect(w.coord.get(t.intent.clientOrderId)?.status).toBe('filled');
    expect(w.ledger.state().positions.get('eth_idr')?.qty.toString()).toBe('0.2');
    await w.coord.sync(); // duplicate sync is a no-op
    expect(w.ledger.state().positions.get('eth_idr')?.qty.toString()).toBe('0.2');
    expect((await w.coord.reconcile()).ok).toBe(true);
  });

  it('timeout AFTER exchange accepted: found by client id, never resent, single order', async () => {
    const w = world();
    w.venue.injectFault('timeout_after_accept');
    const t = await w.coord.submit(buy('0.4', '4000000'));
    expect(t.state).toBe('terminal');
    expect(t.status).toBe('filled');
    expect(w.ledger.state().positions.get('eth_idr')?.qty.toString()).toBe('0.4');
    expect((await w.venue.openOrders()).length + 0).toBe(0);
    expect((await w.coord.reconcile()).ok).toBe(true);
  });

  it('timeout BEFORE accept: stays unknown (fail closed), keeps reservation, then declared not_placed after grace', async () => {
    const w = world();
    w.venue.injectFault('timeout_before_accept');
    const t = await w.coord.submit(buy('0.4', '4000000'));
    expect(t.state).toBe('unknown');
    expect(w.coord.isReconciled()).toBe(false);
    expect(w.ledger.state().committed.gt(0)).toBe(true); // cash stays blocked while we do not know
    await w.coord.sync();
    expect(w.coord.get(t.intent.clientOrderId)?.state).toBe('unknown');
    clock += 31_000;
    await w.coord.sync();
    expect(w.coord.get(t.intent.clientOrderId)?.status).toBe('not_placed');
    expect(w.ledger.state().committed.toString()).toBe('0');
    expect((await w.coord.reconcile()).ok).toBe(true);
  });

  it('unavailable (definitely not sent) and rejects release the reservation immediately', async () => {
    const w = world();
    w.venue.injectFault('unavailable');
    expect((await w.coord.submit(buy('0.4', '4000000'))).status).toBe('not_placed');
    w.venue.injectFault('reject');
    expect((await w.coord.submit(buy('0.4', '4000000'))).status).toBe('rejected');
    expect(w.ledger.state().committed.toString()).toBe('0');
  });

  it('sell: reduce-only, books realized PnL; selling more than held is refused before the exchange', async () => {
    const w = world();
    await w.coord.submit(buy('0.4', '4000000'));
    await expect(w.coord.submit(sell('1', '3990000'))).rejects.toThrow(/exceeds ledger holdings/);
    const t = await w.coord.submit(sell('0.4', '3990000'));
    expect(t.status).toBe('filled');
    expect(w.ledger.state().positions.size).toBe(0);
    expect((await w.coord.reconcile()).ok).toBe(true);
  });

  it('cancel race: cancelling an already-filled order just reports filled', async () => {
    const w = world();
    const t = await w.coord.submit(buy('0.4', '4000000'));
    const after = await w.coord.cancel(t.intent.clientOrderId);
    expect(after.status).toBe('filled');
  });

  it('process restart with an open order: journal restore + sync resumes without double booking', async () => {
    const w = world();
    const t = await w.coord.submit(buy('0.2', '3990000'));
    const journal = w.coord.exportJournal();
    const restarted = w.mk(); // fresh coordinator, same ledger + exchange
    const restored = new ExecutionCoordinator({ ledger: w.ledger, venue: w.venue, now, buyFeeRate: FEE_B, unknownGraceMs: 30_000 }, journal);
    w.setBook({ symbol: 'eth_idr', bids: [['3980000', '5']], asks: [['3989000', '0.4']], at: clock });
    w.venue.tick();
    await restored.sync();
    expect(w.ledger.state().positions.get('eth_idr')?.qty.toString()).toBe('0.2');
    expect((await restored.reconcile()).ok).toBe(true);
    // a coordinator WITHOUT the journal sees the exchange order as an orphan and refuses to call it reconciled
    const w2 = world();
    await w2.coord.submit(buy('0.2', '3990000'));
    const blind = w2.mk();
    const rep = await blind.reconcile();
    expect(rep.mismatches.some((m) => m.kind === 'orphan_open_order')).toBe(true);
    expect(blind.isReconciled()).toBe(false);
    void restarted;
    void t;
  });

  it('reconciliation detects ledger/exchange drift and blocks the risk engine (fail closed)', async () => {
    const w = world();
    await w.coord.submit(buy('0.4', '4000000'));
    w.venue.tamperIdr('-5000'); // exchange lost money the ledger does not know about
    const r = await w.coord.reconcile();
    expect(r.ok).toBe(false);
    expect(r.mismatches.some((m) => m.kind === 'cash')).toBe(true);
    const state = w.ledger.state();
    const marks = new Map([['eth_idr', { bidPrice: '3990000', at: clock }]]);
    const valuation = valuePortfolio(state, marks, clock, { maxMarkAgeMs: 5000, exitFeeRate: FEE_S });
    const d = evaluateBuy(
      { venue: 'indodax', symbol: 'eth_idr', entryPrice: '4000000', stopPrice: '3800000', stepSize: '0.0001', minNotional: '10000', signalAt: clock - 1000 },
      {
        now: clock, state, valuation, approvedSymbols: new Set(['eth_idr']), stops: new Map([['eth_idr', '3800000']]), marks: new Map([['eth_idr', '3990000']]),
        dayStartEquity: valuation.netLiquidationEquity, dayNetFlow: '0', maxSignalAgeMs: 60_000, reconciled: w.coord.isReconciled(), haltNewBuys: false,
      },
      { ...SPEC_DEFAULTS, buyFeeRate: FEE_B, sellFeeRate: FEE_S, slippageRate: '0.001' },
    );
    expect(d.approved).toBe(false);
    expect(d.reasons).toContain('NOT_RECONCILED');
  });
});

describe('PaperVenue persistence', () => {
  it('export -> JSON -> restore keeps balances, orders and expiry identical', async () => {
    const w = world();
    await w.venue.placeOrder(buy('0.4', '4000000'));
    await w.venue.placeOrder(buy('0.2', '3000000'));
    const json = JSON.stringify(w.venue.exportState());
    const v2 = new PaperVenue(
      { buyFeeRate: FEE_B, sellFeeRate: FEE_S, markets: new Map([['eth_idr', { stepSize: '0.0001', minNotional: '10000' }]]), now, maxBookAgeMs: 10_000, restingFraction: '0.5' },
      () => null,
      '0',
    );
    v2.restoreState(JSON.parse(json));
    expect(JSON.stringify(v2.exportState())).toBe(json);
    const b1 = await w.venue.balances();
    const b2 = await v2.balances();
    expect(b2.idrFree.toString()).toBe(b1.idrFree.toString());
    expect(b2.idrLocked.toString()).toBe(b1.idrLocked.toString());
  });
});
