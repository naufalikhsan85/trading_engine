import { D, ZERO, dec } from '../portfolio/money.js';
import type { Dec, DecInput } from '../portfolio/money.js';
import { TERMINAL, VenueTimeoutError, VenueUnavailableError } from './types.js';
import type { ExchangeOrder, ExecutionVenue, OrderBook, OrderIntent, VenueBalances } from './types.js';

export interface PaperConfig {
  /** No defaults: verified Indodax values (or user-confirmed) must be supplied. */
  buyFeeRate: DecInput;
  sellFeeRate: DecInput;
  /** Per-symbol exchange rules from live metadata. Unknown symbol => rejected. */
  markets: ReadonlyMap<string, { stepSize: DecInput; minNotional: DecInput }>;
  now: () => number;
  /** Books older than this are never traded against (resting fills pause, new orders rest). */
  maxBookAgeMs: number;
  /** Max share of the crossing depth a RESTING order may fill per tick (conservative; 0..1). */
  restingFillFraction: DecInput;
}

export interface PaperVenueState {
  idrTotal: string;
  assets: Record<string, string>;
  seq: number;
  expiry: Record<string, number>;
  orders: (Omit<ExchangeOrder, 'requestedQty' | 'limitPrice' | 'filledQty' | 'executedQuote' | 'feeIdr'> & {
    requestedQty: string;
    limitPrice: string;
    filledQty: string;
    executedQuote: string;
    feeIdr: string;
  })[];
}

export type Fault = 'timeout_before_accept' | 'timeout_after_accept' | 'unavailable' | 'reject';

/**
 * Indodax execution stand-in: realistic limit-order semantics against an injected order book, with fault
 * injection. Taker fills walk book depth (VWAP) and may be partial; resting orders fill only when the
 * opposite side CROSSES the limit (touching is not enough) and only a fraction of the crossing depth.
 * It keeps its own balance book, independent of the local ledger, so reconciliation is meaningful.
 */
export class PaperVenue implements ExecutionVenue {
  private readonly orders = new Map<string, ExchangeOrder>();
  private readonly expiry = new Map<string, number>();
  private readonly faults: Fault[] = [];
  private idrTotal: Dec;
  private readonly assetTotal = new Map<string, Dec>();
  private seq = 0;

  constructor(
    private readonly cfg: PaperConfig,
    private readonly getBook: (symbol: string) => OrderBook | null,
    initialIdr: DecInput,
  ) {
    this.idrTotal = dec(initialIdr);
  }

  /** Queue a fault for the next placeOrder call(s). */
  injectFault(f: Fault): void {
    this.faults.push(f);
  }

  /** Test/ops helper: externally move the exchange-side balance (simulates drift or an outside deposit). */
  tamperIdr(delta: DecInput): void {
    this.idrTotal = this.idrTotal.add(delta);
  }

  async placeOrder(intent: OrderIntent): Promise<ExchangeOrder> {
    const existing = this.orders.get(intent.clientOrderId);
    if (existing) return { ...existing }; // idempotent: same client id never makes a second order
    const fault = this.faults.shift();
    if (fault === 'unavailable') throw new VenueUnavailableError('connection refused');
    if (fault === 'timeout_before_accept') throw new VenueTimeoutError('request timed out');

    const order = this.accept(intent, fault === 'reject' ? 'injected_reject' : undefined);
    if (fault === 'timeout_after_accept') throw new VenueTimeoutError('response lost after accept');
    return { ...order };
  }

  async cancelOrder(clientOrderId: string): Promise<ExchangeOrder | null> {
    const o = this.orders.get(clientOrderId);
    if (!o) return null;
    if (!TERMINAL.has(o.status)) this.finish(o, 'cancelled');
    return { ...o }; // cancel race: an already-filled order simply reports filled
  }

  async fetchOrder(clientOrderId: string): Promise<ExchangeOrder | null> {
    const o = this.orders.get(clientOrderId);
    return o ? { ...o } : null;
  }

  async openOrders(): Promise<ExchangeOrder[]> {
    return [...this.orders.values()].filter((o) => !TERMINAL.has(o.status)).map((o) => ({ ...o }));
  }

  async balances(): Promise<VenueBalances> {
    let locked = ZERO;
    const lockedAssets = new Map<string, Dec>();
    for (const o of this.orders.values()) {
      if (TERMINAL.has(o.status)) continue;
      const remaining = o.requestedQty.sub(o.filledQty);
      if (o.side === 'buy') locked = locked.add(remaining.mul(o.limitPrice).mul(dec(1).add(this.cfg.buyFeeRate)));
      else lockedAssets.set(o.symbol, (lockedAssets.get(o.symbol) ?? ZERO).add(remaining));
    }
    const assets = new Map<string, { free: Dec; locked: Dec }>();
    for (const [sym, total] of this.assetTotal) {
      const l = lockedAssets.get(sym) ?? ZERO;
      if (total.gt(0)) assets.set(sym, { free: total.sub(l), locked: l });
    }
    return { idrFree: this.idrTotal.sub(locked), idrLocked: locked, assets };
  }

  /** Advance time: expire old orders and let resting orders fill against the current books. */
  tick(): void {
    const now = this.cfg.now();
    for (const o of this.orders.values()) {
      if (TERMINAL.has(o.status)) continue;
      if ((this.expiry.get(o.clientOrderId) ?? Infinity) <= now) {
        this.finish(o, 'expired');
        continue;
      }
      const book = this.getBook(o.symbol);
      if (!book || now - book.at > this.cfg.maxBookAgeMs) continue;
      const cap = o.requestedQty.sub(o.filledQty).mul(1); // remaining
      this.match(o, book, cap, dec(this.cfg.restingFillFraction));
    }
  }

  private accept(intent: OrderIntent, forcedReject?: string): ExchangeOrder {
    const now = this.cfg.now();
    const base: ExchangeOrder = {
      clientOrderId: intent.clientOrderId,
      exchangeOrderId: `paper-${++this.seq}`,
      symbol: intent.symbol,
      side: intent.side,
      status: 'open',
      requestedQty: intent.quantity,
      limitPrice: intent.limitPrice,
      filledQty: ZERO,
      executedQuote: ZERO,
      feeIdr: ZERO,
      createdAt: now,
      updatedAt: now,
    };
    this.orders.set(intent.clientOrderId, base);
    const reason = forcedReject ?? this.validate(intent);
    if (reason) {
      base.status = 'rejected';
      base.rejectReason = reason;
      return base;
    }
    this.expiry.set(intent.clientOrderId, intent.expiresAt);
    const book = this.getBook(intent.symbol);
    if (book && now - book.at <= this.cfg.maxBookAgeMs) this.match(base, book, intent.quantity, dec(1)); // taker pass
    return base;
  }

  private validate(i: OrderIntent): string | null {
    const m = this.cfg.markets.get(i.symbol);
    if (!m) return 'unknown_market';
    if (i.quantity.lte(0) || i.limitPrice.lte(0)) return 'invalid_quantity_or_price';
    if (!i.quantity.div(m.stepSize).isInteger()) return 'quantity_precision';
    if (i.quantity.mul(i.limitPrice).lt(m.minNotional)) return 'below_min_notional';
    const bal = this.balancesSync(i.clientOrderId);
    if (i.side === 'buy' && bal.idrFree.lt(i.quantity.mul(i.limitPrice).mul(dec(1).add(this.cfg.buyFeeRate)))) return 'insufficient_idr';
    if (i.side === 'sell' && (bal.assets.get(i.symbol)?.free ?? ZERO).lt(i.quantity)) return 'insufficient_asset';
    return null;
  }

  /** Balances excluding one order (so a new order is not counted against itself). */
  private balancesSync(excludeClientId: string): VenueBalances {
    let locked = ZERO;
    const lockedAssets = new Map<string, Dec>();
    for (const o of this.orders.values()) {
      if (o.clientOrderId === excludeClientId || TERMINAL.has(o.status)) continue;
      const remaining = o.requestedQty.sub(o.filledQty);
      if (o.side === 'buy') locked = locked.add(remaining.mul(o.limitPrice).mul(dec(1).add(this.cfg.buyFeeRate)));
      else lockedAssets.set(o.symbol, (lockedAssets.get(o.symbol) ?? ZERO).add(remaining));
    }
    const assets = new Map<string, { free: Dec; locked: Dec }>();
    for (const [sym, total] of this.assetTotal) {
      const l = lockedAssets.get(sym) ?? ZERO;
      assets.set(sym, { free: total.sub(l), locked: l });
    }
    return { idrFree: this.idrTotal.sub(locked), idrLocked: locked, assets };
  }

  /** Walk the opposite side while it crosses the limit; fill at most `fraction` of crossing depth, up to `cap`. */
  private match(o: ExchangeOrder, book: OrderBook, cap: Dec, fraction: Dec): void {
    const levels = o.side === 'buy' ? book.asks : book.bids;
    const crosses = (p: Dec) => (o.side === 'buy' ? p.lte(o.limitPrice) : p.gte(o.limitPrice));
    const crossing: [Dec, Dec][] = [];
    for (const [p, q] of levels) {
      const price = dec(p);
      if (!crosses(price)) break;
      crossing.push([price, dec(q)]);
    }
    if (crossing.length === 0) return;
    const depth = crossing.reduce((a, [, q]) => a.add(q), ZERO);
    let left = D.min(cap, depth.mul(fraction), o.requestedQty.sub(o.filledQty));
    const m = this.cfg.markets.get(o.symbol);
    if (m) left = left.div(m.stepSize).floor().mul(m.stepSize); // fills respect exchange step
    if (left.lte(0)) return;
    let qty = ZERO;
    let quote = ZERO;
    for (const [price, q] of crossing) {
      if (left.lte(0)) break;
      const take = D.min(left, q);
      qty = qty.add(take);
      quote = quote.add(take.mul(price));
      left = left.sub(take);
    }
    if (qty.lte(0)) return;
    const rate = o.side === 'buy' ? this.cfg.buyFeeRate : this.cfg.sellFeeRate;
    const fee = quote.mul(rate);
    o.filledQty = o.filledQty.add(qty);
    o.executedQuote = o.executedQuote.add(quote);
    o.feeIdr = o.feeIdr.add(fee);
    o.updatedAt = this.cfg.now();
    if (o.side === 'buy') {
      this.idrTotal = this.idrTotal.sub(quote).sub(fee);
      this.assetTotal.set(o.symbol, (this.assetTotal.get(o.symbol) ?? ZERO).add(qty));
    } else {
      this.idrTotal = this.idrTotal.add(quote).sub(fee);
      this.assetTotal.set(o.symbol, (this.assetTotal.get(o.symbol) ?? ZERO).sub(qty));
    }
    o.status = o.filledQty.gte(o.requestedQty) ? 'filled' : 'partially_filled';
  }

  private finish(o: ExchangeOrder, status: 'cancelled' | 'expired'): void {
    o.status = status;
    o.updatedAt = this.cfg.now();
  }

  /** JSON-safe snapshot (all numbers as strings) so a multi-day paper run survives restarts. */
  exportState(): PaperVenueState {
    return {
      idrTotal: this.idrTotal.toString(),
      assets: Object.fromEntries([...this.assetTotal].map(([k, v]) => [k, v.toString()])),
      seq: this.seq,
      expiry: Object.fromEntries(this.expiry),
      orders: [...this.orders.values()].map((o) => ({
        ...o,
        requestedQty: o.requestedQty.toString(),
        limitPrice: o.limitPrice.toString(),
        filledQty: o.filledQty.toString(),
        executedQuote: o.executedQuote.toString(),
        feeIdr: o.feeIdr.toString(),
      })),
    };
  }

  restoreState(st: PaperVenueState): void {
    this.idrTotal = dec(st.idrTotal);
    this.seq = st.seq;
    this.assetTotal.clear();
    for (const [k, v] of Object.entries(st.assets)) this.assetTotal.set(k, dec(v));
    this.expiry.clear();
    for (const [k, v] of Object.entries(st.expiry)) this.expiry.set(k, v);
    this.orders.clear();
    for (const o of st.orders) {
      this.orders.set(o.clientOrderId, {
        ...o,
        requestedQty: dec(o.requestedQty),
        limitPrice: dec(o.limitPrice),
        filledQty: dec(o.filledQty),
        executedQuote: dec(o.executedQuote),
        feeIdr: dec(o.feeIdr),
      });
    }
  }

  /** Seed exchange-side holdings (tests / paper bootstrap). */
  seedAsset(symbol: string, qty: DecInput): void {
    this.assetTotal.set(symbol, (this.assetTotal.get(symbol) ?? ZERO).add(qty));
  }
}
