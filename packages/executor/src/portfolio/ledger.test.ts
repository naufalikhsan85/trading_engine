import { describe, expect, it } from 'vitest';
import { Ledger, LedgerError } from './ledger.js';
import { dailyReturn, valuePortfolio } from './valuation.js';

const mkLedger = () => {
  const l = new Ledger();
  l.append({ id: 'd1', at: 1, type: 'deposit', idr: '10000000' });
  return l;
};

describe('Ledger', () => {
  it('deposits are external flow, not PnL', () => {
    const s = mkLedger().state();
    expect(s.cashTotal.toString()).toBe('10000000');
    expect(s.externalFlow.toString()).toBe('10000000');
    expect(s.realizedPnl.toString()).toBe('0');
  });

  it('ignores duplicate event ids (idempotent replay)', () => {
    const l = mkLedger();
    expect(l.append({ id: 'd1', at: 2, type: 'deposit', idr: '10000000' })).toBe(false);
    expect(l.state().cashTotal.toString()).toBe('10000000');
  });

  it('exact Decimal math: 0.1 + 0.2 style sums do not drift', () => {
    const l = new Ledger();
    l.append({ id: 'a', at: 1, type: 'deposit', idr: '0.1' });
    l.append({ id: 'b', at: 2, type: 'deposit', idr: '0.2' });
    expect(l.state().cashTotal.toString()).toBe('0.3');
  });

  it('buy then sell realizes PnL net of both fees (average cost)', () => {
    const l = mkLedger();
    l.append({ id: 'd2', at: 1, type: 'deposit', idr: '10000000' });
    l.append({ id: 'b1', at: 2, type: 'buy_fill', orderId: null, symbol: 'btc_idr', qty: '0.01', price: '1000000000', feeIdr: '21110' });
    l.append({ id: 's1', at: 3, type: 'sell_fill', orderId: null, symbol: 'btc_idr', qty: '0.01', price: '1100000000', feeIdr: '46321' });
    const s = l.state();
    // cost 10,021,110 ; proceeds 11,000,000-46,321=10,953,679 ; realized 932,569
    expect(s.realizedPnl.toString()).toBe('932569');
    expect(s.positions.size).toBe(0);
    expect(s.feesPaid.toString()).toBe('67431');
  });

  it('rejects selling more than held and overspending cash', () => {
    const l = mkLedger();
    expect(() => l.append({ id: 's', at: 2, type: 'sell_fill', orderId: null, symbol: 'btc_idr', qty: '1', price: '1', feeIdr: '0' })).toThrow(LedgerError);
    expect(() => l.append({ id: 'b', at: 2, type: 'buy_fill', orderId: null, symbol: 'btc_idr', qty: '1', price: '99999999999', feeIdr: '0' })).toThrow(LedgerError);
  });

  it('open buy reservations are committed, not free cash; fills consume them', () => {
    const l = mkLedger();
    l.append({ id: 'r1', at: 2, type: 'buy_reserved', orderId: 'o1', symbol: 'eth_idr', idr: '4000000' });
    expect(l.freeCash().toString()).toBe('6000000');
    expect(() => l.append({ id: 'w', at: 3, type: 'withdrawal', idr: '7000000' })).toThrow(LedgerError);
    l.append({ id: 'f1', at: 4, type: 'buy_fill', orderId: 'o1', symbol: 'eth_idr', qty: '1', price: '3900000', feeIdr: '8000' });
    const s = l.state();
    expect(s.committed.toString()).toBe('92000');
    expect(l.freeCash().toString()).toBe('6000000'); // 10M - 3.908M spent - 92k still reserved
    l.append({ id: 'x', at: 5, type: 'buy_released', orderId: 'o1' });
    expect(l.freeCash().toString()).toBe('6092000');
  });

  it('adjustments need a reason and keep an audit trail', () => {
    const l = mkLedger();
    expect(() => l.append({ id: 'adj', at: 2, type: 'adjustment', idr: '5', reason: ' ' })).toThrow(LedgerError);
    l.append({ id: 'adj2', at: 2, type: 'adjustment', idr: '-100', reason: 'reconcile exchange fee rounding' });
    expect(l.history().length).toBe(2);
  });
});

describe('valuation', () => {
  it('values crypto at bid and subtracts exit fees; marks stale/missing => degraded', () => {
    const l = mkLedger();
    l.append({ id: 'b1', at: 2, type: 'buy_fill', orderId: null, symbol: 'btc_idr', qty: '0.01', price: '1000000000', feeIdr: '0' });
    const s = l.state();
    const fresh = valuePortfolio(s, new Map([['btc_idr', { bidPrice: '1000000000', at: 1000 }]]), 2000, { maxMarkAgeMs: 5000, exitFeeRate: '0.005' });
    expect(fresh.cryptoValue.toString()).toBe('10000000');
    expect(fresh.netLiquidationEquity.toString()).toBe('9950000');
    expect(fresh.degraded).toBe(false);
    expect(valuePortfolio(s, new Map(), 2000, { maxMarkAgeMs: 5000, exitFeeRate: '0.005' }).degraded).toBe(true);
    expect(valuePortfolio(s, new Map([['btc_idr', { bidPrice: '1', at: 0 }]]), 999999, { maxMarkAgeMs: 5000, exitFeeRate: '0.005' }).degraded).toBe(true);
  });

  it('daily return excludes deposits and withdrawals', () => {
    expect(dailyReturn('10000000', '11500000', '1000000').toString()).toBe('0.05');
    expect(dailyReturn('10000000', '9000000', '-1000000').toString()).toBe('0');
  });
});
