import { D, ZERO, dec } from './money.js';
import type { Dec, DecInput } from './money.js';

/**
 * Append-only IDR ledger. State is derived by folding events; history is never edited — corrections are
 * explicit `adjustment` events with a reason. Duplicate event ids are ignored (idempotent replays).
 */
export type LedgerEvent =
  | { id: string; at: number; type: 'deposit'; idr: DecInput }
  | { id: string; at: number; type: 'withdrawal'; idr: DecInput }
  /** Open BUY order: IDR (notional + fee reserve) is committed and cannot count as free cash. */
  | { id: string; at: number; type: 'buy_reserved'; orderId: string; symbol: string; idr: DecInput }
  | { id: string; at: number; type: 'buy_released'; orderId: string }
  | { id: string; at: number; type: 'buy_fill'; orderId: string | null; symbol: string; qty: DecInput; price: DecInput; feeIdr: DecInput }
  | { id: string; at: number; type: 'sell_fill'; orderId: string | null; symbol: string; qty: DecInput; price: DecInput; feeIdr: DecInput }
  | { id: string; at: number; type: 'adjustment'; idr: DecInput; reason: string };

export interface Position {
  symbol: string;
  qty: Dec;
  /** Total IDR cost basis incl. buy fees (average-cost method). */
  costBasis: Dec;
}

export interface LedgerState {
  /** Total IDR cash incl. amounts committed to open buy orders. */
  cashTotal: Dec;
  /** IDR committed to open buy orders. */
  committed: Dec;
  positions: ReadonlyMap<string, Position>;
  realizedPnl: Dec;
  feesPaid: Dec;
  /** Deposits minus withdrawals — external capital, never trading PnL. */
  externalFlow: Dec;
}

export class LedgerError extends Error {}

export class Ledger {
  private readonly events: LedgerEvent[] = [];
  private readonly seen = new Set<string>();
  private cash = ZERO;
  private ext = ZERO;
  private realized = ZERO;
  private fees = ZERO;
  private readonly reserved = new Map<string, Dec>();
  private readonly pos = new Map<string, Position>();

  /** Returns false if the event id was already applied (no-op). Throws LedgerError on invariant violations. */
  append(e: LedgerEvent): boolean {
    if (this.seen.has(e.id)) return false;
    this.apply(e);
    this.seen.add(e.id);
    this.events.push(e);
    return true;
  }

  hasReservation(orderId: string): boolean {
    return this.reserved.has(orderId);
  }

  history(): readonly LedgerEvent[] {
    return this.events;
  }

  state(): LedgerState {
    let committed = ZERO;
    for (const v of this.reserved.values()) committed = committed.add(v);
    return {
      cashTotal: this.cash,
      committed,
      positions: new Map([...this.pos].map(([k, p]) => [k, { ...p }])),
      realizedPnl: this.realized,
      feesPaid: this.fees,
      externalFlow: this.ext,
    };
  }

  /** IDR that is neither spent nor committed. */
  freeCash(): Dec {
    return this.state().cashTotal.sub(this.state().committed);
  }

  private apply(e: LedgerEvent): void {
    switch (e.type) {
      case 'deposit': {
        const v = positive(e.idr, 'deposit');
        this.cash = this.cash.add(v);
        this.ext = this.ext.add(v);
        return;
      }
      case 'withdrawal': {
        const v = positive(e.idr, 'withdrawal');
        if (this.cash.sub(this.state().committed).lt(v)) throw new LedgerError('withdrawal exceeds free cash');
        this.cash = this.cash.sub(v);
        this.ext = this.ext.sub(v);
        return;
      }
      case 'buy_reserved': {
        const v = positive(e.idr, 'reservation');
        if (this.reserved.has(e.orderId)) throw new LedgerError(`order ${e.orderId} already reserved`);
        if (this.cash.sub(this.state().committed).lt(v)) throw new LedgerError('reservation exceeds free cash');
        this.reserved.set(e.orderId, v);
        return;
      }
      case 'buy_released': {
        if (!this.reserved.delete(e.orderId)) throw new LedgerError(`order ${e.orderId} has no reservation`);
        return;
      }
      case 'buy_fill': {
        const qty = positive(e.qty, 'qty');
        const price = positive(e.price, 'price');
        const fee = nonNegative(e.feeIdr, 'fee');
        const cost = qty.mul(price).add(fee);
        // A fill consumes its order's reservation first, then free cash.
        const res = e.orderId ? this.reserved.get(e.orderId) : undefined;
        const fromFree = res ? D.max(cost.sub(res), ZERO) : cost;
        if (this.cash.sub(this.state().committed).lt(fromFree)) throw new LedgerError('buy fill exceeds available cash');
        if (e.orderId && res) {
          const left = res.sub(cost);
          if (left.gt(0)) this.reserved.set(e.orderId, left);
          else this.reserved.delete(e.orderId);
        }
        this.cash = this.cash.sub(cost);
        this.fees = this.fees.add(fee);
        const p = this.pos.get(e.symbol) ?? { symbol: e.symbol, qty: ZERO, costBasis: ZERO };
        this.pos.set(e.symbol, { symbol: e.symbol, qty: p.qty.add(qty), costBasis: p.costBasis.add(cost) });
        return;
      }
      case 'sell_fill': {
        const qty = positive(e.qty, 'qty');
        const price = positive(e.price, 'price');
        const fee = nonNegative(e.feeIdr, 'fee');
        const p = this.pos.get(e.symbol);
        if (!p || p.qty.lt(qty)) throw new LedgerError(`sell ${e.symbol} exceeds holdings`);
        const proceeds = qty.mul(price).sub(fee);
        const basisSold = p.costBasis.mul(qty).div(p.qty);
        this.cash = this.cash.add(proceeds);
        this.fees = this.fees.add(fee);
        this.realized = this.realized.add(proceeds.sub(basisSold));
        const left = p.qty.sub(qty);
        if (left.isZero()) this.pos.delete(e.symbol);
        else this.pos.set(e.symbol, { symbol: e.symbol, qty: left, costBasis: p.costBasis.sub(basisSold) });
        return;
      }
      case 'adjustment': {
        if (!e.reason.trim()) throw new LedgerError('adjustment needs a reason');
        const v = dec(e.idr);
        if (this.cash.add(v).lt(this.state().committed)) throw new LedgerError('adjustment would break commitments');
        this.cash = this.cash.add(v);
        return;
      }
    }
  }
}

function positive(v: DecInput, what: string): Dec {
  const d = dec(v);
  if (!d.isFinite() || d.lte(0)) throw new LedgerError(`${what} must be > 0`);
  return d;
}
function nonNegative(v: DecInput, what: string): Dec {
  const d = dec(v);
  if (!d.isFinite() || d.lt(0)) throw new LedgerError(`${what} must be >= 0`);
  return d;
}
