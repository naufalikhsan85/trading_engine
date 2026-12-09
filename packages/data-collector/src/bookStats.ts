import { Decimal } from 'decimal.js';
import type { BookLevel, BookSnapshot, ExchangeId } from '@algo/contracts';

/** Builds a stored snapshot (top `depth` levels per side) with spread in bps and qty imbalance. */
export function buildBookSnapshot(
  exchange: ExchangeId,
  symbol: string,
  ts: number,
  bids: BookLevel[],
  asks: BookLevel[],
  depth = 20,
): BookSnapshot {
  const b = bids.slice(0, depth);
  const a = asks.slice(0, depth);

  let spreadBps: string | null = null;
  const bestBid = b[0];
  const bestAsk = a[0];
  if (bestBid && bestAsk) {
    const bid = new Decimal(bestBid[0]);
    const ask = new Decimal(bestAsk[0]);
    const mid = bid.plus(ask).div(2);
    if (mid.gt(0)) spreadBps = ask.minus(bid).div(mid).times(10_000).toFixed(4);
  }

  let imbalance: string | null = null;
  const bidQty = b.reduce((s, l) => s.plus(l[1]), new Decimal(0));
  const askQty = a.reduce((s, l) => s.plus(l[1]), new Decimal(0));
  const total = bidQty.plus(askQty);
  if (total.gt(0)) imbalance = bidQty.minus(askQty).div(total).toFixed(6);

  return { exchange, symbol, ts, bids: b, asks: a, spreadBps, imbalance };
}
