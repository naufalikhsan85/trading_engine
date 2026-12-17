import { describe, expect, it } from 'vitest';
import { Decimal } from 'decimal.js';
import { config } from '../../config/config.js';
import { BinanceExchange } from './binanceExchange.js';

function roundToStep(value: Decimal, step: string): string {
  const stepDecimal = new Decimal(step);
  return value.div(stepDecimal).floor().mul(stepDecimal).toFixed();
}

describe('BinanceExchange (testnet)', () => {
  const exchange = new BinanceExchange();

  it('T017: connects and authenticates', async () => {
    const connected = await exchange.ping();
    expect(connected).toBe(true);
  });

  it('T018: fetches account balances', async () => {
    const balances = await exchange.getBalances();
    expect(Array.isArray(balances)).toBe(true);
    expect(balances.length).toBeGreaterThan(0);
    expect(balances[0]).toHaveProperty('asset');
    expect(balances[0]).toHaveProperty('free');
  });

  it('T019: fetches market list', async () => {
    const markets = await exchange.getMarkets();
    expect(markets.length).toBeGreaterThan(0);
    const btcusdt = markets.find((m) => m.symbol === 'BTCUSDT');
    expect(btcusdt).toBeDefined();
    expect(btcusdt?.tickSize).not.toBe('0');
  });

  it('T020-T022: fetches orderbook, places order and cancels it', async () => {
    const orderBook = await exchange.getOrderBook('BTCUSDT', 5);
    expect(orderBook.bids.length).toBeGreaterThan(0);
    expect(orderBook.asks.length).toBeGreaterThan(0);

    const markets = await exchange.getMarkets();
    const btcusdt = markets.find((m) => m.symbol === 'BTCUSDT');
    if (!btcusdt) throw new Error('BTCUSDT market not found');

    const bestBid = new Decimal(orderBook.bids[0]?.price ?? '0');
    const limitPrice = roundToStep(bestBid.mul('0.6'), btcusdt.tickSize);

    const minNotional = new Decimal(btcusdt.minNotional || '10');
    const rawQuantity = minNotional.mul('1.5').div(limitPrice);
    const quantity = roundToStep(rawQuantity, btcusdt.stepSize);

    const placed = await exchange.placeOrder({
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'LIMIT',
      price: limitPrice,
      quantity,
    });
    expect(placed.exchangeOrderId).toBeTruthy();
    expect(placed.status).toBe('NEW');

    await exchange.cancelOrder('BTCUSDT', placed.exchangeOrderId);
  });
});

describe.runIf(config.BINANCE_MAINNET_API_KEY)('BinanceExchange (mainnet, read-only)', () => {
  const mainnetExchange = new BinanceExchange({
    apiKey: config.BINANCE_MAINNET_API_KEY,
    privateKey: config.BINANCE_PRIVATE_KEY,
    useTestnet: false,
  });

  it('connects and authenticates against mainnet', async () => {
    const connected = await mainnetExchange.ping();
    expect(connected).toBe(true);
  });

  it('fetches mainnet account balances', async () => {
    const balances = await mainnetExchange.getBalances();
    expect(Array.isArray(balances)).toBe(true);
    expect(balances.length).toBeGreaterThan(0);
  });

  it('fetches mainnet market list', async () => {
    const markets = await mainnetExchange.getMarkets();
    expect(markets.length).toBeGreaterThan(0);
    const btcusdt = markets.find((m) => m.symbol === 'BTCUSDT');
    expect(btcusdt).toBeDefined();
  });
});
