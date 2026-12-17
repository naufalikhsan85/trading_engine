import { D, ZERO, dec, evaluateBuy, floorToStep, valuePortfolio } from '@algo/executor';
import type { Dec, Mark, OrderBook, OrderIntent, RiskContext, Valuation } from '@algo/executor';
import { decideV2 } from '@algo/strategy';
import type { Bar } from '@algo/strategy';
import type { PaperRunConfig } from './config.js';
import type { Runtime, TickReport } from './state.js';

const DAY = 86_400_000;

export interface TickInput {
  now: number;
  /** FINALIZED daily bars only (the still-forming bar must already be excluded). */
  bars: ReadonlyMap<string, readonly Bar[]>;
  /** symbol -> trailing quote volume known at the last bar (for the liquidity filter). */
  liquidity: ReadonlyMap<string, number>;
  fetchBook: (symbol: string) => Promise<OrderBook | null>;
  /** Operator pause: no NEW entries (exits and stops are never blocked). */
  paused?: boolean;
}

/** Price you would actually get selling `qty` into the bids (VWAP); falls back to the worst level if shallow. */
export function vwapBid(book: OrderBook, qty: Dec): Dec | null {
  if (book.bids.length === 0) return null;
  let left = qty;
  let cost = ZERO;
  let last = dec(book.bids[0]![0]);
  for (const [p, q] of book.bids) {
    last = dec(p);
    const take = D.min(left, dec(q));
    cost = cost.add(take.mul(p));
    left = left.sub(take);
    if (left.lte(0)) break;
  }
  if (left.gt(0)) cost = cost.add(left.mul(last)); // shallow book: assume the rest sells at the worst level
  return qty.gt(0) ? cost.div(qty) : last;
}

export function valuate(rt: Runtime, cfg: PaperRunConfig, now: number): Valuation {
  const s = rt.ledger.state();
  const marks = new Map<string, Mark>();
  for (const p of s.positions.values()) {
    const b = rt.books.get(p.symbol);
    const px = b ? vwapBid(b, p.qty) : null;
    if (b && px) marks.set(p.symbol, { bidPrice: px, at: b.at });
  }
  return valuePortfolio(s, marks, now, { maxMarkAgeMs: cfg.maxBookAgeMs, exitFeeRate: cfg.limits.sellFeeRate });
}

export const dateOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/**
 * One daily paper tick. Order of operations: sanity/freshness gates -> decision -> books -> sync/reconcile
 * -> exits -> entries (risk engine) -> sync/reconcile -> report. Idempotent per decision bar: a second run
 * for the same bar does nothing. Entries are blocked unless data is fresh AND ledger==exchange.
 */
export async function runTick(rt: Runtime, cfg: PaperRunConfig, inp: TickInput): Promise<TickReport> {
  const warnings: string[] = [];
  const actions: TickReport['actions'] = [];
  const base = (extra: Partial<TickReport>): TickReport => finish(rt, cfg, inp.now, { warnings, actions, ...extra });

  /** Skipped ticks still report true equity, so held assets need fresh marks. */
  const skip = async (reason: string, keep: boolean, extra: Partial<TickReport> = {}): Promise<TickReport> => {
    rt.books.clear();
    for (const s of rt.ledger.state().positions.keys()) {
      const b = await inp.fetchBook(s);
      if (b) rt.books.set(s, b);
    }
    await rt.coord.reconcile(); // a skipped report must still say truthfully whether ledger == exchange
    const r = base({ skipped: reason, ...extra });
    return keep ? record(rt, r) : r;
  };
  const bench = inp.bars.get(cfg.benchmark);
  const lastBar = bench?.[bench.length - 1];
  if (!bench || !lastBar) return skip('no_benchmark_data', true);
  if (inp.now - (lastBar.time + DAY) > cfg.maxBarAgeDays * DAY) return skip('stale_bars', true);
  if (rt.lastAsOf === lastBar.time) return skip('already_ran_for_bar', false, { asOf: dateOf(lastBar.time) });

  const decision = decideV2(inp.bars, cfg.benchmark, cfg.v2, inp.liquidity);

  // Books for everything we hold, have orders on, or might buy.
  const openNow = await rt.venue.openOrders();
  const need = new Set([...rt.ledger.state().positions.keys(), ...openNow.map((o) => o.symbol), ...decision.target]);
  rt.books.clear();
  for (const s of need) {
    const b = await inp.fetchBook(s);
    if (b) rt.books.set(s, b);
    else warnings.push(`no order book for ${s}`);
  }
  rt.venue.tick();
  await rt.coord.sync();
  const rec0 = await rt.coord.reconcile();
  if (!rec0.ok) warnings.push(`reconcile: ${rec0.mismatches.map((m) => `${m.kind}(${m.detail})`).join('; ')}`);

  // Forget stops of symbols we no longer hold nor are buying.
  const trackedBuys = () => rt.coord.exportJournal().filter((t) => t.state !== 'terminal' && t.intent.side === 'buy');
  const alive = () => new Set([...rt.ledger.state().positions.keys(), ...trackedBuys().map((t) => t.intent.symbol)]);
  for (const sym of [...rt.stops.keys()]) if (!alive().has(sym)) rt.stops.delete(sym);

  // Day mark for the daily-loss breaker.
  const today = dateOf(inp.now);
  const v0 = valuate(rt, cfg, inp.now);
  if (!rt.day || rt.day.date !== today) {
    if (v0.degraded) warnings.push(`day-start equity taken with degraded valuation: ${v0.degradedReasons.join(', ')}`);
    rt.day = { date: today, startEquity: v0.netLiquidationEquity.toString(), startExternalFlow: rt.ledger.state().externalFlow.toString() };
  }

  const band = dec(cfg.priceBandRate);
  const fresh = (b: OrderBook | undefined): b is OrderBook => !!b && inp.now - b.at <= cfg.maxBookAgeMs;

  // ---- Exits (never gated by risk: reducing exposure is always allowed) ----
  for (const p of rt.ledger.state().positions.values()) {
    const sym = p.symbol;
    const [stopPx, since] = (rt.stops.get(sym) ?? '').split('|');
    const lows = (inp.bars.get(sym) ?? []).filter((b) => b.time > Number(since ?? 0)).map((b) => b.low);
    let reason: string | null = null;
    if (stopPx && lows.length && Math.min(...lows) <= Number(stopPx)) reason = 'stop_breached';
    else if (!decision.tradeable) reason = 'regime_off';
    else if (!decision.target.includes(sym)) reason = 'dropped_rank';
    if (!reason) continue;
    const book = rt.books.get(sym);
    if (!fresh(book)) {
      warnings.push(`exit ${sym} (${reason}) postponed: no fresh book`);
      continue;
    }
    const pending = rt.coord.exportJournal().filter((t) => t.state !== 'terminal' && t.intent.side === 'sell' && t.intent.symbol === sym);
    if (pending.length) continue;
    const meta = cfg.markets.get(sym);
    const qty = floorToStep(p.qty, meta?.stepSize ?? 0);
    if (qty.lte(0)) continue;
    const limit = dec(book.bids[0]![0]).mul(dec(1).sub(band));
    if (meta && qty.mul(limit).lt(meta.minNotional)) {
      warnings.push(`exit ${sym} (${reason}) impossible: ${qty.mul(limit).toFixed(0)} IDR is below the exchange minimum notional (dust)`);
      continue;
    }
    const t = await rt.coord.submit(intent(sym, 'sell', qty, limit, `paper-${dateOf(lastBar.time)}-${sym}-sell`, inp.now, cfg));
    actions.push({ symbol: sym, action: 'sell', reason, qty: qty.toString(), status: String(t.status), price: t.intent.limitPrice.toString(), cid: t.intent.clientOrderId });
  }

  // ---- Entries ----
  if (decision.tradeable) {
    if (!rt.coord.isReconciled()) warnings.push('entries blocked: ledger/exchange not reconciled');
    else {
      for (const sym of decision.target) {
        const st = rt.ledger.state();
        if (st.positions.has(sym)) continue;
        const buys = trackedBuys();
        if (buys.some((t) => t.intent.symbol === sym)) continue;
        if (st.positions.size + new Set(buys.map((t) => t.intent.symbol)).size >= (cfg.v2.topK ?? 3)) break;
        const e = decision.ranked.find((r) => r.symbol === sym);
        const book = rt.books.get(sym);
        const meta = cfg.markets.get(sym);
        if (!e || !meta) {
          warnings.push(`skip ${sym}: ${!e ? 'no signal' : 'no exchange metadata'}`);
          continue;
        }
        if (!fresh(book) || book.asks.length === 0) {
          warnings.push(`skip ${sym}: no fresh book`);
          continue;
        }
        const ask = dec(book.asks[0]![0]);
        const stop = dec(e.stop);
        const val = valuate(rt, cfg, inp.now);
        const ctx: RiskContext = {
          now: inp.now,
          state: st,
          valuation: val,
          approvedSymbols: cfg.approved,
          stops: new Map([...st.positions.keys()].map((k) => [k, (rt.stops.get(k) ?? '').split('|')[0] || '0'])),
          marks: new Map([...st.positions.values()].map((p) => [p.symbol, vwapBid(rt.books.get(p.symbol) ?? { symbol: p.symbol, bids: [], asks: [], at: 0 }, p.qty) ?? ZERO])),
          dayStartEquity: rt.day.startEquity,
          dayNetFlow: st.externalFlow.sub(rt.day.startExternalFlow),
          maxSignalAgeMs: cfg.maxSignalAgeMs,
          reconciled: rt.coord.isReconciled(),
          haltNewBuys: inp.paused === true,
        };
        const d = evaluateBuy(
          { venue: 'indodax', symbol: sym, entryPrice: ask, stopPrice: stop, stepSize: meta.stepSize, minNotional: meta.minNotional, signalAt: decision.asOf + DAY },
          ctx,
          cfg.limits,
        );
        if (!d.approved) {
          actions.push({ symbol: sym, action: 'buy_rejected', reason: d.reasons.join(',') });
          continue;
        }
        const limit = ask.mul(dec(1).add(cfg.limits.slippageRate));
        const t = await rt.coord.submit(intent(sym, 'buy', d.approvedQuantity, limit, `paper-${dateOf(lastBar.time)}-${sym}-buy`, inp.now, cfg));
        rt.stops.set(sym, `${stop.toString()}|${decision.asOf}`);
        actions.push({ symbol: sym, action: 'buy', reason: `rank#${decision.target.indexOf(sym) + 1}`, qty: d.approvedQuantity.toString(), status: String(t.status), price: t.intent.limitPrice.toString(), cid: t.intent.clientOrderId });
      }
    }
  }

  await rt.coord.sync();
  const rec1 = await rt.coord.reconcile();
  if (!rec1.ok) warnings.push(`post-trade reconcile: ${rec1.mismatches.map((m) => `${m.kind}(${m.detail})`).join('; ')}`);
  rt.lastAsOf = decision.asOf;
  return record(
    rt,
    base({
      asOf: dateOf(decision.asOf),
      regime: decision.regime,
      macroOk: decision.macroOk,
      tradeable: decision.tradeable,
      paused: inp.paused === true,
      target: decision.target,
      ranked: decision.ranked.slice(0, 5).map((r) => ({ symbol: r.symbol, rs: Number(r.rs.toFixed(4)) })),
      reconciled: rt.coord.isReconciled(),
      mismatches: rec1.mismatches.map((m) => `${m.kind}: ${m.detail}`),
    }),
  );
}

/**
 * Operator "close everything" (paper): cancels open buys and sells every position into the bids, independent of
 * the daily bar. Deterministic client order ids per request, so a retry cannot double-sell.
 */
export async function runFlatten(
  rt: Runtime,
  cfg: PaperRunConfig,
  inp: { now: number; fetchBook: (symbol: string) => Promise<OrderBook | null> },
  requestId: string,
): Promise<TickReport> {
  const warnings: string[] = [];
  const actions: TickReport['actions'] = [];
  rt.books.clear();
  const held = [...rt.ledger.state().positions.keys()];
  const openBuys = rt.coord.exportJournal().filter((t) => t.state !== 'terminal' && t.intent.side === 'buy');
  for (const s of new Set([...held, ...openBuys.map((t) => t.intent.symbol)])) {
    const b = await inp.fetchBook(s);
    if (b) rt.books.set(s, b);
    else warnings.push(`no order book for ${s}`);
  }
  rt.venue.tick();
  await rt.coord.sync();
  for (const t of openBuys) {
    await rt.coord.cancel(t.intent.clientOrderId);
    actions.push({ symbol: t.intent.symbol, action: 'cancel_buy', reason: 'manual_flatten' });
  }
  await rt.coord.sync();
  const band = dec(cfg.priceBandRate);
  for (const p of rt.ledger.state().positions.values()) {
    const book = rt.books.get(p.symbol);
    const meta = cfg.markets.get(p.symbol);
    if (!book || inp.now - book.at > cfg.maxBookAgeMs || book.bids.length === 0) {
      warnings.push(`flatten ${p.symbol} postponed: no fresh book`);
      continue;
    }
    const qty = floorToStep(p.qty, meta?.stepSize ?? 0);
    const limit = dec(book.bids[0]![0]).mul(dec(1).sub(band));
    if (qty.lte(0) || (meta && qty.mul(limit).lt(meta.minNotional))) {
      warnings.push(`flatten ${p.symbol} impossible: below the exchange minimum (dust)`);
      continue;
    }
    const t = await rt.coord.submit(intent(p.symbol, 'sell', qty, limit, `paper-manual-${requestId}-${p.symbol}-sell`, inp.now, cfg));
    rt.stops.delete(p.symbol);
    actions.push({ symbol: p.symbol, action: 'sell', reason: 'manual_flatten', qty: qty.toString(), status: String(t.status), price: t.intent.limitPrice.toString(), cid: t.intent.clientOrderId });
  }
  await rt.coord.sync();
  const rec = await rt.coord.reconcile();
  if (!rec.ok) warnings.push(`reconcile: ${rec.mismatches.map((m) => `${m.kind}(${m.detail})`).join('; ')}`);
  return record(rt, finish(rt, cfg, inp.now, { warnings, actions, skipped: 'manual_flatten', paused: true, reconciled: rt.coord.isReconciled(), mismatches: rec.mismatches.map((m) => `${m.kind}: ${m.detail}`) }));
}

export function intent(symbol: string, side: 'buy' | 'sell', quantity: Dec, limitPrice: Dec, clientOrderId: string, now: number, cfg: PaperRunConfig, strategyId = 'v2-momentum-paper'): OrderIntent {
  return { venue: 'indodax', symbol, side, type: 'limit', quantity, limitPrice, clientOrderId, strategyId, expiresAt: now + cfg.orderTtlMs };
}

export function record(rt: Runtime, r: TickReport): TickReport {
  rt.reports.push(r);
  return r;
}

export function finish(rt: Runtime, cfg: PaperRunConfig, now: number, p: Partial<TickReport> & Pick<TickReport, 'warnings' | 'actions'>): TickReport {
  const v = valuate(rt, cfg, now);
  const E = v.netLiquidationEquity;
  const st = rt.ledger.state();
  return {
    at: now,
    asOf: null,
    regime: null,
    macroOk: null,
    tradeable: null,
    target: [],
    ranked: [],
    reconciled: rt.coord.isReconciled(),
    mismatches: [],
    ...p,
    equityIdr: E.toFixed(0),
    cashIdr: st.cashTotal.toFixed(0),
    reserveRatio: E.gt(0) ? v.freeCash.div(E).toFixed(4) : '0',
    cryptoAllocation: E.gt(0) ? v.cryptoValue.add(v.committed).div(E).toFixed(4) : '0',
    positions: [...st.positions.values()].map((pos) => ({
      symbol: pos.symbol,
      qty: pos.qty.toString(),
      valueIdr: (rt.books.get(pos.symbol) ? pos.qty.mul(vwapBid(rt.books.get(pos.symbol) as OrderBook, pos.qty) ?? 0) : ZERO).toFixed(0),
      stop: (rt.stops.get(pos.symbol) ?? '').split('|')[0] || null,
    })),
  };
}
