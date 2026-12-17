import { describe, expect, it } from 'vitest';
import { Decimal } from 'decimal.js';
import { IndodaxExchange } from './indodaxExchange.js';

describe('IndodaxExchange', () => {
  const exchange = new IndodaxExchange();

  it('T023: connects and authenticates', async () => {
    const connected = await exchange.ping();
    expect(connected).toBe(true);
  });

  it('T024: fetches account balances', async () => {
    const balances = await exchange.getBalances();
    expect(Array.isArray(balances)).toBe(true);
    expect(balances.length).toBeGreaterThan(0);
    expect(balances[0]).toHaveProperty('asset');
    expect(balances[0]).toHaveProperty('free');
  });

  it('T025: fetches market list', async () => {
    const markets = await exchange.getMarkets();
    expect(markets.length).toBeGreaterThan(0);
    const btcidr = markets.find((m) => m.symbol === 'btc_idr');
    expect(btcidr).toBeDefined();
    expect(btcidr?.baseAsset).toBe('BTC');
    expect(btcidr?.quoteAsset).toBe('IDR');
  });

  it('T026: fetches orderbook', async () => {
    const orderBook = await exchange.getOrderBook('btc_idr');
    expect(orderBook.bids.length).toBeGreaterThan(0);
    expect(orderBook.asks.length).toBeGreaterThan(0);
  });

  it('T027-T028: places a minimal limit order and cancels it', async () => {
    const orderBook = await exchange.getOrderBook('btc_idr');
    const markets = await exchange.getMarkets();
    const btcidr = markets.find((m) => m.symbol === 'btc_idr');
    if (!btcidr) throw new Error('btc_idr market not found');

    const bestBid = new Decimal(orderBook.bids[0]?.price ?? '0');
    const price = bestBid.mul('0.8').toFixed(0);

    const minQuantity = new Decimal(btcidr.minNotional).div(price).mul('1.5');
    const quantity = minQuantity.toFixed(8);

    const placed = await exchange.placeOrder({
      symbol: 'btc_idr',
      side: 'BUY',
      type: 'LIMIT',
      price,
      quantity,
    });
    expect(placed.exchangeOrderId).toBeTruthy();

    await exchange.cancelOrder('btc_idr', placed.exchangeOrderId, 'BUY');
  });
});
