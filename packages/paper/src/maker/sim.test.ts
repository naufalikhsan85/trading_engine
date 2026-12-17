import { describe, expect, it } from 'vitest';
import { DEFAULT_MAKER, simulateMaker, summarize } from './sim.js';
import type { SimSnap, SimTrade } from './sim.js';

const snap = (ts: number, bidPx: number, askPx: number, bidQty = 100, askQty = 100): SimSnap => ({ ts, bidPx, bidQty, askPx, askQty });
const sell = (ts: number, price: number, qty: number): SimTrade => ({ ts, price, qty, side: 'sell' });
const buy = (ts: number, price: number, qty: number): SimTrade => ({ ts, price, qty, side: 'buy' });
// 1000 / 1010: ~99.5 bps spread, wide enough to quote. Notional 500k => 500 units per order.
const P = { notionalIdr: 500_000, tick: 1 };

describe('maker round-trip simulator', () => {
  it('does not quote when the spread is too tight', () => {
    const r = simulateMaker([snap(0, 1000, 1001)], [sell(1, 999, 9999)], P);
    expect(r.bidsPosted).toBe(0);
    expect(r.cycles).toHaveLength(0);
  });

  it('does not fill while the queue ahead is not consumed', () => {
    const r = simulateMaker([snap(0, 1000, 1010, 100)], [sell(1, 1000, 60)], P);
    expect(r.bidsPosted).toBe(1);
    expect(r.bidsFilled).toBe(0);
  });

  it('fills only after the queue ahead is consumed, then exits at the maker ask for a profit', () => {
    const snaps = [snap(0, 1000, 1010, 100, 50)];
    const trades = [
      sell(1, 1000, 100), // eats the 100 ahead of us, nothing left over
      sell(2, 1000, 500), // fills our whole 500 units
      buy(3, 1010, 50), // eats the 50 ahead of our ask
      buy(4, 1010, 500), // fills our ask
    ];
    const r = simulateMaker(snaps, trades, P);
    expect(r.bidsFilled).toBe(1);
    expect(r.cycles).toHaveLength(1);
    const c = r.cycles[0]!;
    expect(c.exit).toBe('maker');
    expect(c.entryPx).toBe(1000);
    expect(c.exitPx).toBe(1010);
    const cost = 500 * 1000 * (1 + DEFAULT_MAKER.feeMakerBuy);
    const proceeds = 500 * 1010 * (1 - DEFAULT_MAKER.feeMakerSell);
    expect(c.netIdr).toBeCloseTo(proceeds - cost, 6);
    expect(c.netIdr).toBeLessThan(500 * 10); // fees take a real bite out of the 10-IDR spread
  });

  it('a trade strictly through our price fills us regardless of the queue', () => {
    const r = simulateMaker([snap(0, 1000, 1010, 10_000)], [sell(1, 999, 500)], P);
    expect(r.bidsFilled).toBe(1);
  });

  it('stops out at taker cost when the bid collapses', () => {
    const snaps = [snap(0, 1000, 1010, 0, 50), snap(10, 980, 990)];
    const r = simulateMaker(snaps, [sell(1, 999, 500)], P);
    expect(r.cycles).toHaveLength(1);
    const c = r.cycles[0]!;
    expect(c.exit).toBe('stop');
    expect(c.netIdr).toBeLessThan(0);
  });

  it('the resting sell is never priced below break-even plus margin', () => {
    // Touch ask (1001) is below break-even, so the sell must wait higher: a buy at 1001 must NOT fill it.
    const snaps = [snap(0, 995, 1005, 0, 10), snap(5, 995, 1001, 0, 10)];
    const r = simulateMaker(snaps, [sell(1, 994, 500), buy(6, 1001, 9999)], { ...P, minSpreadBps: 40 });
    expect(r.cycles.filter((c) => c.exit === 'maker')).toHaveLength(0);
  });

  it('reports inventory still open at the end of data', () => {
    const r = simulateMaker([snap(0, 1000, 1010, 0, 10)], [sell(1, 999, 500)], P);
    expect(r.open).not.toBeNull();
    expect(summarize(r).openNetIdr).toBeLessThan(0);
  });

  it('a closed quote gate prevents bids; a cancel gate pulls an unfilled bid before the sell arrives', () => {
    const snaps = [snap(0, 1000, 1010, 0, 10), snap(5, 1000, 1010, 0, 10)];
    const blocked = simulateMaker(snaps, [sell(1, 999, 500)], P, { allowQuote: () => false });
    expect(blocked.bidsPosted).toBe(0);
    const cancelled = simulateMaker(snaps, [sell(6, 999, 500)], P, { cancelBid: (s) => s.ts === 5 });
    expect(cancelled.bidsPosted).toBe(1); // a new bid is only posted on a LATER snapshot
    expect(cancelled.bidsFilled).toBe(0); // the bid was already cancelled when the through-trade printed
  });
});
