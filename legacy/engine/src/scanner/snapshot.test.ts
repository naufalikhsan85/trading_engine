import { describe, expect, it } from 'vitest';
import { buildSnapshot } from './snapshot.js';
import type { OrderBook, ExchangeTicker } from '../shared/types/exchange.js';

describe('buildSnapshot', () => {
  const orderBook: OrderBook = {
    symbol: 'BTCUSDT',
    bids: [
      { price: '100', quantity: '2' },
      { price: '99', quantity: '1' },
    ],
    asks: [
      { price: '101', quantity: '3' },
      { price: '102', quantity: '1' },
    ],
  };

  const ticker: ExchangeTicker = {
    symbol: 'BTCUSDT',
    lastPrice: '100',
    highPrice: '110',
    lowPrice: '90',
    volume: '1000',
  };

  it('computes bid/ask/spread from best levels', () => {
    const snapshot = buildSnapshot('BINANCE', 'BTCUSDT', orderBook, ticker, new Date());
    expect(snapshot.bid).toBe('100.00000000');
    expect(snapshot.ask).toBe('101.00000000');
    expect(snapshot.spread).toBe('1.00000000');
  });

  it('computes depth and imbalance', () => {
    const snapshot = buildSnapshot('BINANCE', 'BTCUSDT', orderBook, ticker, new Date());
    expect(snapshot.bidDepth).toBe('3.00000000');
    expect(snapshot.askDepth).toBe('4.00000000');
    // (3 - 4) / 7 = -0.142857...
    expect(snapshot.imbalance).toBe('-0.14285714');
  });

  it('computes volatility from high/low/last', () => {
    const snapshot = buildSnapshot('BINANCE', 'BTCUSDT', orderBook, ticker, new Date());
    // (110 - 90) / 100 = 0.2
    expect(snapshot.volatility).toBe('0.20000000');
  });

  it('handles empty order book without throwing', () => {
    const empty: OrderBook = { symbol: 'BTCUSDT', bids: [], asks: [] };
    const snapshot = buildSnapshot('BINANCE', 'BTCUSDT', empty, ticker, new Date());
    expect(snapshot.bid).toBe('0.00000000');
    expect(snapshot.ask).toBe('0.00000000');
    expect(snapshot.imbalance).toBe('0.00000000');
  });
});
