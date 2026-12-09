import { ZERO, dec } from '../portfolio/money.js';
import type { Dec, DecInput } from '../portfolio/money.js';
import type { Ledger } from '../portfolio/ledger.js';
import { TERMINAL, VenueTimeoutError, VenueUnavailableError } from './types.js';
import type { ExchangeOrder, ExecutionVenue, OrderIntent } from './types.js';

/** Lifecycle of an order from the coordinator's point of view. */
export type TrackedState = 'open' | 'unknown' | 'terminal';

export interface Tracked {
  intent: OrderIntent;
  state: TrackedState;
  /** Last venue status seen (null while unknown and never confirmed). */
  status: ExchangeOrder['status'] | 'not_placed' | null;
  filledQty: Dec;
  executedQuote: Dec;
  feeIdr: Dec;
  unknownSince: number | null;
}

export interface CoordinatorDeps {
  ledger: Ledger;
  venue: ExecutionVenue;
  now: () => number;
  buyFeeRate: DecInput;
  /** An unknown order that the venue still cannot find after this long is declared not placed. */
  unknownGraceMs: number;
  /** Cash tolerance when comparing ledger and exchange (IDR). */
  reconcileToleranceIdr?: DecInput;
}

export interface Mismatch {
  kind: 'cash' | 'committed' | 'position' | 'orphan_open_order' | 'missing_open_order' | 'unknown_order';
  detail: string;
}
export interface ReconcileReport {
  ok: boolean;
  mismatches: Mismatch[];
  at: number;
}

/**
 * Spec 9: runs the order lifecycle and keeps the IDR ledger in step with the exchange.
 * Rules: reserve cash before sending; never resend an order whose state is unknown (look it up by client
 * id instead); apply fills as deltas of cumulative figures (duplicate-safe); release leftover
 * reservations when an order ends; fail closed (`isReconciled()` false) while anything is unresolved.
 */
export class ExecutionCoordinator {
  private readonly tracked = new Map<string, Tracked>();
  private lastReport: ReconcileReport | null = null;

  constructor(
    private readonly d: CoordinatorDeps,
    restore: readonly Tracked[] = [],
  ) {
    for (const t of restore) this.tracked.set(t.intent.clientOrderId, { ...t });
  }

  /** Snapshot for persistence; feed it back to the constructor after a restart. */
  exportJournal(): Tracked[] {
    return [...this.tracked.values()].map((t) => ({ ...t }));
  }

  get(clientOrderId: string): Tracked | undefined {
    return this.tracked.get(clientOrderId);
  }

  /** True only after a clean reconcile and with no unknown-state orders. Feed this to the risk engine. */
  isReconciled(): boolean {
    if ([...this.tracked.values()].some((t) => t.state === 'unknown')) return false;
    return this.lastReport?.ok === true;
  }

  /**
   * Submit an already risk-approved order. BUY: IDR (limit notional + fee) is reserved in the ledger first.
   * SELL: must be backed by ledger holdings (reduce-only).
   */
  async submit(intent: OrderIntent): Promise<Tracked> {
    const cid = intent.clientOrderId;
    if (this.tracked.has(cid)) return this.tracked.get(cid) as Tracked;
    const st = this.d.ledger.state();
    if (intent.side === 'buy') {
      const idr = intent.quantity.mul(intent.limitPrice).mul(dec(1).add(this.d.buyFeeRate));
      this.d.ledger.append({ id: `res:${cid}`, at: this.d.now(), type: 'buy_reserved', orderId: cid, symbol: intent.symbol, idr });
    } else if ((st.positions.get(intent.symbol)?.qty ?? ZERO).lt(intent.quantity)) {
      throw new Error(`sell ${intent.symbol} exceeds ledger holdings`);
    }
    const t: Tracked = { intent, state: 'open', status: null, filledQty: ZERO, executedQuote: ZERO, feeIdr: ZERO, unknownSince: null };
    this.tracked.set(cid, t);
    try {
      this.apply(t, await this.d.venue.placeOrder(intent));
    } catch (e) {
      if (e instanceof VenueUnavailableError) {
        this.end(t, 'not_placed'); // definitively never left the building
      } else if (e instanceof VenueTimeoutError) {
        t.state = 'unknown'; // may or may not exist: look it up, never blindly resend
        t.unknownSince = this.d.now();
        await this.refresh(t);
      } else throw e;
    }
    return t;
  }

  async cancel(clientOrderId: string): Promise<Tracked> {
    const t = this.must(clientOrderId);
    if (t.state === 'terminal') return t;
    const snap = await this.d.venue.cancelOrder(clientOrderId);
    if (snap) this.apply(t, snap);
    return t;
  }

  /** Pull the latest state of every non-terminal order and apply new fills / endings. */
  async sync(): Promise<void> {
    for (const t of this.tracked.values()) if (t.state !== 'terminal') await this.refresh(t);
  }

  /** Compare ledger vs exchange (cash, commitments, holdings, open orders). Updates `isReconciled()`. */
  async reconcile(): Promise<ReconcileReport> {
    const mismatches: Mismatch[] = [];
    const tol = dec(this.d.reconcileToleranceIdr ?? 0);
    const s = this.d.ledger.state();
    const b = await this.d.venue.balances();
    const open = await this.d.venue.openOrders();

    for (const t of this.tracked.values()) {
      if (t.state === 'unknown') mismatches.push({ kind: 'unknown_order', detail: t.intent.clientOrderId });
    }
    const venueCash = b.idrFree.add(b.idrLocked);
    if (venueCash.sub(s.cashTotal).abs().gt(tol)) mismatches.push({ kind: 'cash', detail: `ledger ${s.cashTotal} vs exchange ${venueCash}` });
    if (b.idrLocked.sub(s.committed).abs().gt(tol)) mismatches.push({ kind: 'committed', detail: `ledger ${s.committed} vs exchange locked ${b.idrLocked}` });
    const syms = new Set([...s.positions.keys(), ...b.assets.keys()]);
    for (const sym of syms) {
      const l = s.positions.get(sym)?.qty ?? ZERO;
      const a = b.assets.get(sym);
      const v = a ? a.free.add(a.locked) : ZERO;
      if (!l.eq(v)) mismatches.push({ kind: 'position', detail: `${sym} ledger ${l} vs exchange ${v}` });
    }
    const trackedOpen = new Set([...this.tracked.values()].filter((t) => t.state === 'open').map((t) => t.intent.clientOrderId));
    for (const o of open) if (!trackedOpen.has(o.clientOrderId)) mismatches.push({ kind: 'orphan_open_order', detail: o.clientOrderId });
    const venueOpen = new Set(open.map((o) => o.clientOrderId));
    for (const id of trackedOpen) if (!venueOpen.has(id)) mismatches.push({ kind: 'missing_open_order', detail: id });

    this.lastReport = { ok: mismatches.length === 0, mismatches, at: this.d.now() };
    return this.lastReport;
  }

  private must(id: string): Tracked {
    const t = this.tracked.get(id);
    if (!t) throw new Error(`unknown order ${id}`);
    return t;
  }

  private async refresh(t: Tracked): Promise<void> {
    let snap: ExchangeOrder | null;
    try {
      snap = await this.d.venue.fetchOrder(t.intent.clientOrderId);
    } catch {
      return; // venue unreachable: stay as-is (unknown stays unknown) and retry on the next sync
    }
    if (snap) {
      this.apply(t, snap);
      return;
    }
    if (t.state === 'unknown' && t.unknownSince !== null && this.d.now() - t.unknownSince >= this.d.unknownGraceMs) {
      this.end(t, 'not_placed');
    }
  }

  /** Fold a venue snapshot into tracked state + ledger. Safe to call repeatedly with the same snapshot. */
  private apply(t: Tracked, snap: ExchangeOrder): void {
    if (t.state === 'unknown') {
      t.state = 'open';
      t.unknownSince = null;
    }
    const dq = snap.filledQty.sub(t.filledQty);
    if (dq.gt(0)) {
      const dQuote = snap.executedQuote.sub(t.executedQuote);
      const dFee = snap.feeIdr.sub(t.feeIdr);
      const price = dQuote.div(dq);
      const cid = t.intent.clientOrderId;
      const base = { id: `fill:${cid}:${snap.filledQty.toString()}`, at: this.d.now(), orderId: cid, symbol: t.intent.symbol, qty: dq, price, feeIdr: dFee };
      this.d.ledger.append(t.intent.side === 'buy' ? { ...base, type: 'buy_fill' } : { ...base, type: 'sell_fill' });
      t.filledQty = snap.filledQty;
      t.executedQuote = snap.executedQuote;
      t.feeIdr = snap.feeIdr;
      // Price improvement leaves the reservation larger than what the exchange keeps locked for the
      // remainder: re-base it to remaining qty at the limit price so ledger and exchange agree.
      if (t.intent.side === 'buy' && !TERMINAL.has(snap.status) && this.d.ledger.hasReservation(cid)) {
        const remaining = snap.requestedQty.sub(snap.filledQty);
        this.d.ledger.append({ id: `rel:${cid}:${snap.filledQty.toString()}`, at: this.d.now(), type: 'buy_released', orderId: cid });
        this.d.ledger.append({
          id: `res:${cid}:${snap.filledQty.toString()}`,
          at: this.d.now(),
          type: 'buy_reserved',
          orderId: cid,
          symbol: t.intent.symbol,
          idr: remaining.mul(snap.limitPrice).mul(dec(1).add(this.d.buyFeeRate)),
        });
      }
    }
    t.status = snap.status;
    if (TERMINAL.has(snap.status)) this.end(t, snap.status);
  }

  private end(t: Tracked, status: Tracked['status']): void {
    t.state = 'terminal';
    t.status = status;
    t.unknownSince = null;
    const cid = t.intent.clientOrderId;
    if (t.intent.side === 'buy' && this.d.ledger.hasReservation(cid)) {
      this.d.ledger.append({ id: `rel:${cid}`, at: this.d.now(), type: 'buy_released', orderId: cid });
    }
  }
}
