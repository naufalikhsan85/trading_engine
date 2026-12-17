import { describe, expect, it } from 'vitest';
import { crossVenuePairs } from './crossVenue.js';
import type { ExchangeId, SymbolInfo } from './market.js';

const sym = (exchange: ExchangeId, symbol: string, base: string, quote: string, status: SymbolInfo['status'] = 'trading'): SymbolInfo => ({
  exchange, symbol, base, quote, status, tickSize: null, stepSize: null, minNotional: null, updatedAt: 0,
});

describe('crossVenuePairs', () => {
  const binance = [
    sym('binance', 'BTCUSDT', 'BTC', 'USDT'),
    sym('binance', 'ETHUSDT', 'ETH', 'USDT'),
    sym('binance', 'ETHBTC', 'ETH', 'BTC'),
    sym('binance', 'DOGEUSDT', 'DOGE', 'USDT', 'halted'),
    sym('binance', 'ONLYBINUSDT', 'ONLYBIN', 'USDT'),
  ];
  const indodax = [
    sym('indodax', 'btc_idr', 'btc', 'idr'),
    sym('indodax', 'eth_idr', 'eth', 'idr', 'halted'),
    sym('indodax', 'doge_idr', 'doge', 'idr'),
    sym('indodax', 'btc_usdt', 'btc', 'usdt'),
  ];

  it('matches trading USDT pairs to trading IDR pairs by base asset only', () => {
    expect(crossVenuePairs(binance, indodax)).toEqual([{ base: 'BTC', binance: 'BTCUSDT', indodax: 'btc_idr' }]);
  });
});
