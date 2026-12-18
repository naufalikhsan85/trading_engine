import { D, ZERO, dec, evaluateBuy, floorToStep } from '@algo/executor';
import type { OrderBook, RiskContext } from '@algo/executor';
import { VOTE_DEFAULTS, decideVote } from '@algo/strategy';
import type { VoteBar, VoteParams } from '@algo/strategy';
import type { PaperRunConfig } from './config.js';
import { dateOf, finish, intent, record, valuate, vwapBid } from './loop.js';
import type { Runtime, TickReport } from './state.js';

const DAY = 86_400_000;
export const VOTE_STRATEGY_ID = 'vote-momentum-paper';

export interface VoteTickInput {
  now: number;
  /** FINALIZED daily bars of every Indodax IDR pair (the whole market: the universe is chosen point-in-time). */
  bars: ReadonlyMap<string, readonly VoteBar[]>;
  /** First bar time the loader asked for (series that start later were listed inside the window). */
  windowStart: number;
  funding?: ReadonlyMap<string, ReadonlyMap<number, number>>;
  quoteVolume?: ReadonlyMap<string, ReadonlyMap<number, number>>;
  fetchBook: (symbol: string) => Promise<OrderBook | null>;
  paused?: boolean;
  /** Data completeness note from the loader, shown in the report. */
  coverage?: string;
  /**
   * Order-id stamp of this decision. Default: the decision bar's date (one decision per day). A lane that decides
   * several times a day (4-hour lane) must pass a finer stamp, or a same-day re-entry would reuse a client order id.
   */
  idStamp?: string;
  /** Strategy id on the order intents (default: the daily vote lane). */
  strategyId?: string;
}

/** rt.stops value for this lane: `<current protective level>|<entry bar open time>`. */
const parseStop = (v: string | undefined): { stop: string; entryBar: number } | null => {
  const [s, e] = (v ?? '').split('|');
  return s && e && Number.isFinite(Number(e)) ? { stop: s, entryBar: Number(e) } : null;
};

/**
 * One daily tick of the momentum-vote lane. Same skeleton as the V2 lane (gates -> decision -> books ->
 * sync/reconcile -> exits -> entries -> reconcile -> report), idempotent per decision bar. Differences:
 * exits come from the strategy (chandelier 3 ATR on closes, 60-bar cap) and are not tied to the regime, and the
 * strategy sizes positions (ATR parity) with the risk engine as the outer guard (the smaller size wins).
 */
export async function runVoteTick(rt: Runtime, cfg: PaperRunConfig, params: Partial<VoteParams>, inp: VoteTickInput): Promise<TickReport> {
  const p = { ...VOTE_DEFAULTS, ...params };
  const strategyId = inp.strategyId ?? VOTE_STRATEGY_ID;
  const warnings: string[] = [];
  const actions: TickReport['actions'] = [];
  const base = (extra: Partial<TickReport>): TickReport => finish(rt, cfg, inp.now, { warnings, actions, ...extra });
  const skip = async (reason: string, keep: boolean, extra: Partial<TickReport> = {}): Promise<TickReport> => {
    rt.books.clear();
    for (const s of rt.ledger.state().positions.keys()) {
      const b = await inp.fetchBook(s);
      if (b) rt.books.set(s, b);
    }
    await rt.coord.reconcile();
    const r = base({ skipped: reason, ...extra });
    return keep ? record(rt, r) : r;
  };
  const bench = inp.bars.get(cfg.benchmark);
  const lastBar = bench?.[bench.length - 1];
  if (!bench || !lastBar) return skip('no_benchmark_data', true);
  if (inp.now - (lastBar.time + DAY) > cfg.maxBarAgeDays * DAY) return skip('stale_bars', true);
  if (rt.lastAsOf === lastBar.time) return skip('already_ran_for_bar', false, { asOf: dateOf(lastBar.time) });

  const trackedBuys = () => rt.coord.exportJournal().filter((t) => t.state !== 'terminal' && t.intent.side === 'buy');
  // Held = positions and buys still working; the entry bar is the bar whose open we bought at.
  const held = new Map<string, { entryBarTime: number }>();
  for (const sym of new Set([...rt.ledger.state().positions.keys(), ...trackedBuys().map((t) => t.intent.symbol)])) {
    const st = parseStop(rt.stops.get(sym));
    if (!st) warnings.push(`${sym}: no entry record, trailing stop starts from today`);
    held.set(sym, { entryBarTime: st?.entryBar ?? lastBar.time });
  }

  const decision = decideVote({ bars: inp.bars, benchmark: cfg.benchmark, windowStart: inp.windowStart, funding: inp.funding, quoteVolume: inp.quoteVolume, held }, p);

  const openNow = await rt.venue.openOrders();
  const need = new Set([...rt.ledger.state().positions.keys(), ...openNow.map((o) => o.symbol), ...decision.entries.map((e) => e.symbol)]);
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

  const alive = () => new Set([...rt.ledger.state().positions.keys(), ...trackedBuys().map((t) => t.intent.symbol)]);
  for (const sym of [...rt.stops.keys()]) if (!alive().has(sym)) rt.stops.delete(sym);
  // The protective level shown and used for open-risk accounting follows the trailing stop.
  for (const [sym, tr] of decision.trail) {
    const st = parseStop(rt.stops.get(sym));
    if (Number.isFinite(tr.stop) && tr.stop > 0) rt.stops.set(sym, `${tr.stop}|${st?.entryBar ?? held.get(sym)!.entryBarTime}`);
  }
  for (const sym of held.keys()) if (!rt.stops.has(sym)) rt.stops.set(sym, `0|${held.get(sym)!.entryBarTime}`);
  for (const sym of rt.ledger.state().positions.keys()) {
    if (!decision.trail.has(sym) && held.get(sym)!.entryBarTime <= lastBar.time) warnings.push(`${sym}: no usable bars, exit rule cannot be evaluated`);
  }

  const today = dateOf(inp.now);
  const v0 = valuate(rt, cfg, inp.now);
  if (!rt.day || rt.day.date !== today) {
    if (v0.degraded) warnings.push(`day-start equity taken with degraded valuation: ${v0.degradedReasons.join(', ')}`);
    rt.day = { date: today, startEquity: v0.netLiquidationEquity.toString(), startExternalFlow: rt.ledger.state().externalFlow.toString() };
  }

  const band = dec(cfg.priceBandRate);
  const fresh = (b: OrderBook | undefined): b is OrderBook => !!b && inp.now - b.at <= cfg.maxBookAgeMs;

  // ---- Exits (never gated by risk) ----
  for (const x of decision.exits) {
    const pos = rt.ledger.state().positions.get(x.symbol);
    if (!pos) continue;
    const book = rt.books.get(x.symbol);
    if (!fresh(book) || book.bids.length === 0) {
      warnings.push(`exit ${x.symbol} (${x.reason}) postponed: no fresh book`);
      continue;
    }
    if (rt.coord.exportJournal().some((t) => t.state !== 'terminal' && t.intent.side === 'sell' && t.intent.symbol === x.symbol)) continue;
    const meta = cfg.markets.get(x.symbol);
    const qty = floorToStep(pos.qty, meta?.stepSize ?? 0);
    if (qty.lte(0)) continue;
    const limit = dec(book.bids[0]![0]).mul(dec(1).sub(band));
    if (meta && qty.mul(limit).lt(meta.minNotional)) {
      warnings.push(`exit ${x.symbol} (${x.reason}) impossible: below the exchange minimum notional (dust)`);
      continue;
    }
    const t = await rt.coord.submit(intent(x.symbol, 'sell', qty, limit, `vote-${inp.idStamp ?? dateOf(lastBar.time)}-${x.symbol}-sell`, inp.now, cfg, strategyId));
    actions.push({ symbol: x.symbol, action: 'sell', reason: x.reason, qty: qty.toString(), status: String(t.status), price: t.intent.limitPrice.toString(), cid: t.intent.clientOrderId });
  }

  // ---- Entries ----
  if (decision.tradeable && decision.entries.length) {
    if (!rt.coord.isReconciled()) warnings.push('entries blocked: ledger/exchange not reconciled');
    else {
      for (const e of decision.entries) {
        const st = rt.ledger.state();
        const buys = trackedBuys();
        if (st.positions.has(e.symbol) || buys.some((t) => t.intent.symbol === e.symbol)) continue;
        if (new Set([...st.positions.keys(), ...buys.map((t) => t.intent.symbol)]).size >= p.slots) break;
        const book = rt.books.get(e.symbol);
        const meta = cfg.markets.get(e.symbol);
        if (!meta) {
          warnings.push(`skip ${e.symbol}: no exchange metadata`);
          continue;
        }
        if (!fresh(book) || book.asks.length === 0) {
          warnings.push(`skip ${e.symbol}: no fresh book`);
          continue;
        }
        const ask = dec(book.asks[0]![0]);
        const fill = ask.mul(dec(1).add(cfg.limits.slippageRate));
        const val = valuate(rt, cfg, inp.now);
        const E = val.netLiquidationEquity;
        const ctx: RiskContext = {
          now: inp.now,
          state: st,
          valuation: val,
          approvedSymbols: cfg.approved,
          stops: new Map([...st.positions.keys()].map((k) => [k, parseStop(rt.stops.get(k))?.stop ?? '0'])),
          marks: new Map([...st.positions.values()].map((q) => [q.symbol, vwapBid(rt.books.get(q.symbol) ?? { symbol: q.symbol, bids: [], asks: [], at: 0 }, q.qty) ?? ZERO])),
          dayStartEquity: rt.day.startEquity,
          dayNetFlow: st.externalFlow.sub(rt.day.startExternalFlow),
          maxSignalAgeMs: cfg.maxSignalAgeMs,
          reconciled: rt.coord.isReconciled(),
          haltNewBuys: inp.paused === true,
        };
        const d = evaluateBuy(
          { venue: 'indodax', symbol: e.symbol, entryPrice: ask, stopPrice: String(e.stop), stepSize: meta.stepSize, minNotional: meta.minNotional, signalAt: decision.asOf + DAY },
          ctx,
          cfg.limits,
        );
        if (!d.approved) {
          actions.push({ symbol: e.symbol, action: 'buy_rejected', reason: d.reasons.join(',') });
          continue;
        }
        // Strategy size (ATR parity, capped) vs the engine's ceiling: the smaller wins.
        const want = floorToStep(E.mul(String(e.targetFrac)).div(fill), meta.stepSize);
        const qty = D.min(d.approvedQuantity, want);
        if (qty.mul(fill).lt(E.mul(p.minPosPct))) {
          actions.push({ symbol: e.symbol, action: 'buy_skipped', reason: 'below_min_position' });
          continue;
        }
        if (qty.mul(fill).lt(meta.minNotional)) {
          actions.push({ symbol: e.symbol, action: 'buy_skipped', reason: 'BELOW_MIN_NOTIONAL' });
          continue;
        }
        const t = await rt.coord.submit(intent(e.symbol, 'buy', qty, fill, `vote-${inp.idStamp ?? dateOf(lastBar.time)}-${e.symbol}-buy`, inp.now, cfg, strategyId));
        rt.stops.set(e.symbol, `${e.stop}|${decision.asOf + DAY}`);
        actions.push({ symbol: e.symbol, action: 'buy', reason: `liq#${e.rank + 1} votes ${e.votes}/6 size ${(e.targetFrac * 100).toFixed(1)}%`, qty: qty.toString(), status: String(t.status), price: t.intent.limitPrice.toString(), cid: t.intent.clientOrderId });
      }
    }
  }

  await rt.coord.sync();
  const rec1 = await rt.coord.reconcile();
  if (!rec1.ok) warnings.push(`post-trade reconcile: ${rec1.mismatches.map((m) => `${m.kind}(${m.detail})`).join('; ')}`);
  if (decision.unfiltered.length > p.topN / 2) warnings.push(`funding/volume filters inactive for ${decision.unfiltered.length} of the liquid pairs (no Binance data)`);
  rt.lastAsOf = decision.asOf;
  const top = decision.universe.slice(0, p.topN);
  return record(
    rt,
    base({
      asOf: dateOf(decision.asOf),
      regime: decision.regime ? 'on' : 'off',
      macroOk: decision.macro,
      tradeable: decision.tradeable,
      paused: inp.paused === true,
      target: decision.entries.map((e) => e.symbol),
      ranked: top.map((r) => ({ symbol: r.symbol, rs: r.votes })),
      reconciled: rt.coord.isReconciled(),
      mismatches: rec1.mismatches.map((m) => `${m.kind}: ${m.detail}`),
      vote: {
        universe: top.map((r) => ({
          symbol: r.symbol,
          votes: r.votes,
          crowded: r.crowded,
          surging: r.surging,
          funding14d: r.funding14d === null ? null : Number(r.funding14d.toPrecision(4)),
          surge: r.surge === null ? null : Number(r.surge.toFixed(3)),
        })),
        exits: decision.exits.map((x) => ({ symbol: x.symbol, reason: x.reason })),
        coverage: inp.coverage ?? '',
        unfiltered: decision.unfiltered.length,
        excluded: decision.excluded.length,
      },
    }),
  );
}
