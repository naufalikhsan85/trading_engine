/**
 * Passive (maker) round-trip simulator over RECORDED order-book snapshots and trades.
 *
 * It answers one question honestly: if a resting limit buy at the best bid, followed by a resting limit sell, had
 * been run on real recorded data, would it have earned more than the fees? Fills are conservative:
 *   - a resting order only fills when real aggressor trades hit its price, after the queue AHEAD of it (as seen in the
 *     snapshot when it was posted) has been consumed by those trades; cancellations ahead of us are NOT assumed;
 *   - a trade strictly through our price fills us completely;
 *   - open inventory is protected by a taker stop and a maximum holding time, both paid at taker cost.
 * Pure and deterministic: no I/O, no clock.
 */
export interface SimSnap {
  ts: number;
  bidPx: number;
  bidQty: number;
  askPx: number;
  askQty: number;
}

export interface SimTrade {
  ts: number;
  price: number;
  qty: number;
  /** Aggressor side. */
  side: 'buy' | 'sell';
}

export interface MakerParams {
  /** IDR size of each entry. */
  notionalIdr: number;
  /** Only quote while the touch spread (bps of mid) is at least this wide. */
  minSpreadBps: number;
  bidTtlMs: number;
  maxHoldMs: number;
  /** Taker exit when the bid falls this fraction below the entry price. */
  stopPct: number;
  /** After an exit, wait before quoting again. */
  cooldownMs: number;
  /** Required extra margin over break-even for the resting sell. */
  minNetMargin: number;
  feeMakerBuy: number;
  feeMakerSell: number;
  feeTakerSell: number;
  /** Extra slippage on taker exits (fraction). */
  takerSlippage: number;
  /** Price grid (0 = unrounded). Used to round the resting sell up. */
  tick: number;
}

/**
 * Indodax IDR maker fee guesses: 0.10% trading fee + 0.0111% exchange fee on buy; plus 0.21% tax on sell.
 * UNVERIFIED against the live account: treat every result as conditional on these numbers.
 */
export const DEFAULT_MAKER: MakerParams = {
  notionalIdr: 500_000,
  minSpreadBps: 40,
  bidTtlMs: 15 * 60_000,
  maxHoldMs: 6 * 3_600_000,
  stopPct: 0.015,
  cooldownMs: 60_000,
  minNetMargin: 0.0005,
  feeMakerBuy: 0.001111,
  feeMakerSell: 0.003111,
  feeTakerSell: 0.004211,
  takerSlippage: 0.001,
  tick: 0,
};

export type ExitKind = 'maker' | 'stop' | 'timeout' | 'open';

export interface Cycle {
  entryTs: number;
  exitTs: number;
  entryPx: number;
  exitPx: number;
  qty: number;
  exit: ExitKind;
  netIdr: number;
  netRet: number;
}

export interface MakerResult {
  cycles: Cycle[];
  bidsPosted: number;
  bidsFilled: number;
  /** Inventory still held when the data ended (marked at the last bid, taker cost). */
  open: Cycle | null;
}

type Ev = { kind: 'snap'; ts: number; s: SimSnap } | { kind: 'trade'; ts: number; t: SimTrade };

interface Resting {
  px: number;
  ahead: number;
  remaining: number;
  filled: number;
  placedTs: number;
}

/** Consume a trade against a resting order, returning the quantity filled. */
function consume(o: Resting, tradePx: number, tradeQty: number, through: boolean): number {
  let avail = tradeQty;
  if (!through) {
    const used = Math.min(o.ahead, avail);
    o.ahead -= used;
    avail -= used;
  } else {
    o.ahead = 0;
  }
  const fill = Math.min(o.remaining, avail);
  o.remaining -= fill;
  o.filled += fill;
  return fill;
}

function roundUp(px: number, tick: number): number {
  return tick > 0 ? Math.ceil(px / tick - 1e-9) * tick : px;
}

/**
 * Optional gates, evaluated on every book snapshot (research filters such as order-book imbalance or a lead from
 * another venue). They only ever REMOVE quoting opportunities; they cannot create fills.
 */
export interface MakerGates {
  /** Return false to skip posting a new bid on this snapshot. */
  allowQuote?: (s: SimSnap) => boolean;
  /** Return true to cancel a resting, still-unfilled bid on this snapshot (a partial fill is kept and held). */
  cancelBid?: (s: SimSnap) => boolean;
}

export function simulateMaker(snaps: readonly SimSnap[], trades: readonly SimTrade[], params: Partial<MakerParams> = {}, gates: MakerGates = {}): MakerResult {
  const p: MakerParams = { ...DEFAULT_MAKER, ...params };
  const evs: Ev[] = [
    ...snaps.map((s): Ev => ({ kind: 'snap', ts: s.ts, s })),
    ...trades.map((t): Ev => ({ kind: 'trade', ts: t.ts, t })),
  ].sort((a, b) => a.ts - b.ts || (a.kind === 'snap' ? -1 : 1));

  const cycles: Cycle[] = [];
  let bidsPosted = 0;
  let bidsFilled = 0;
  let state = 'idle' as 'idle' | 'bid' | 'hold';
  let bid = null as Resting | null;
  let ask = null as Resting | null;
  let entryPx = 0;
  let qty = 0;
  let holdTs = 0;
  let cooldownUntil = 0;
  let last = null as SimSnap | null;

  const close = (exit: ExitKind, ts: number, exitPx: number, maker: boolean): void => {
    const cost = qty * entryPx * (1 + p.feeMakerBuy);
    const proceeds = qty * exitPx * (1 - (maker ? p.feeMakerSell : p.feeTakerSell));
    cycles.push({ entryTs: holdTs, exitTs: ts, entryPx, exitPx, qty, exit, netIdr: proceeds - cost, netRet: proceeds / cost - 1 });
    state = 'idle';
    bid = null;
    ask = null;
    cooldownUntil = ts + p.cooldownMs;
  };

  const startHold = (ts: number): void => {
    // Resting sell: at the touch ask, but never below break-even plus the required margin.
    const be = entryPx * (1 + p.feeMakerBuy) / (1 - p.feeMakerSell) * (1 + p.minNetMargin);
    const px = roundUp(Math.max(last?.askPx ?? 0, be), p.tick);
    const atTouch = last !== null && px === last.askPx;
    ask = { px, ahead: atTouch ? (last as SimSnap).askQty : 0, remaining: qty, filled: 0, placedTs: ts };
    state = 'hold';
    holdTs = ts;
  };

  for (const e of evs) {
    if (e.kind === 'snap') {
      const s = e.s;
      last = s;
      if (state === 'idle') {
        const mid = (s.bidPx + s.askPx) / 2;
        const spreadBps = mid > 0 ? ((s.askPx - s.bidPx) / mid) * 10_000 : 0;
        if (e.ts >= cooldownUntil && s.bidPx > 0 && s.askPx > s.bidPx && spreadBps >= p.minSpreadBps && (gates.allowQuote?.(s) ?? true)) {
          bid = { px: s.bidPx, ahead: s.bidQty, remaining: p.notionalIdr / s.bidPx, filled: 0, placedTs: e.ts };
          bidsPosted++;
          state = 'bid';
        }
      } else if (state === 'bid' && bid) {
        if (e.ts - bid.placedTs >= p.bidTtlMs || gates.cancelBid?.(s) === true) {
          if (bid.filled > 0) {
            bidsFilled++;
            entryPx = bid.px;
            qty = bid.filled;
            startHold(e.ts);
          } else {
            state = 'idle';
            bid = null;
          }
        }
      } else if (state === 'hold' && ask) {
        if (s.bidPx > 0 && s.bidPx <= entryPx * (1 - p.stopPct)) close('stop', e.ts, s.bidPx * (1 - p.takerSlippage), false);
        else if (e.ts - holdTs >= p.maxHoldMs && s.bidPx > 0) close('timeout', e.ts, s.bidPx * (1 - p.takerSlippage), false);
      }
      continue;
    }
    const t = e.t;
    if (state === 'bid' && bid && t.side === 'sell' && t.price <= bid.px) {
      consume(bid, t.price, t.qty, t.price < bid.px);
      if (bid.remaining <= 1e-12) {
        bidsFilled++;
        entryPx = bid.px;
        qty = bid.filled;
        startHold(e.ts);
      }
    } else if (state === 'hold' && ask && t.side === 'buy' && t.price >= ask.px) {
      consume(ask, t.price, t.qty, t.price > ask.px);
      if (ask.remaining <= 1e-12) close('maker', e.ts, ask.px, true);
    }
  }

  let open: Cycle | null = null;
  if (state === 'hold' && last) {
    const px = last.bidPx * (1 - p.takerSlippage);
    const cost = qty * entryPx * (1 + p.feeMakerBuy);
    const proceeds = qty * px * (1 - p.feeTakerSell);
    open = { entryTs: holdTs, exitTs: last.ts, entryPx, exitPx: px, qty, exit: 'open', netIdr: proceeds - cost, netRet: proceeds / cost - 1 };
  }
  return { cycles, bidsPosted, bidsFilled, open };
}

export interface MakerSummary {
  cycles: number;
  bidsPosted: number;
  bidFillRate: number;
  makerExits: number;
  stops: number;
  timeouts: number;
  winRate: number;
  netIdr: number;
  avgNetRetPct: number;
  /** Mark-to-market of any inventory left open when the data ended. */
  openNetIdr: number;
}

export function summarize(r: MakerResult): MakerSummary {
  const n = r.cycles.length;
  const win = r.cycles.filter((c) => c.netIdr > 0).length;
  return {
    cycles: n,
    bidsPosted: r.bidsPosted,
    bidFillRate: r.bidsPosted > 0 ? r.bidsFilled / r.bidsPosted : 0,
    makerExits: r.cycles.filter((c) => c.exit === 'maker').length,
    stops: r.cycles.filter((c) => c.exit === 'stop').length,
    timeouts: r.cycles.filter((c) => c.exit === 'timeout').length,
    winRate: n > 0 ? win / n : 0,
    netIdr: r.cycles.reduce((a, c) => a + c.netIdr, 0),
    avgNetRetPct: n > 0 ? (r.cycles.reduce((a, c) => a + c.netRet, 0) / n) * 100 : 0,
    openNetIdr: r.open?.netIdr ?? 0,
  };
}
