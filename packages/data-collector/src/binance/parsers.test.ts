import { describe, expect, it } from 'vitest';
import {
  parseExchangeInfo,
  parseKlineRow,
  parseWsAggTrade,
  parseWsKline,
  parseWsTicker,
  symbolFromStream,
  type RawKlineRow,
} from './parsers.js';

describe('binance parsers', () => {
  it('parses exchangeInfo filters and status', () => {
    const out = parseExchangeInfo(
      {
        symbols: [
          {
            symbol: 'BTCUSDT',
            status: 'TRADING',
            baseAsset: 'BTC',
            quoteAsset: 'USDT',
            isSpotTradingAllowed: true,
            filters: [
              { filterType: 'PRICE_FILTER', tickSize: '0.01000000' },
              { filterType: 'LOT_SIZE', stepSize: '0.00001000' },
              { filterType: 'NOTIONAL', minNotional: '5.00000000' },
            ],
          },
          { symbol: 'OLDUSDT', status: 'BREAK', baseAsset: 'OLD', quoteAsset: 'USDT', filters: [] },
          { symbol: 'NOSPOT', status: 'TRADING', baseAsset: 'X', quoteAsset: 'Y', isSpotTradingAllowed: false, filters: [] },
        ],
      },
      1,
    );
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ symbol: 'BTCUSDT', status: 'trading', tickSize: '0.01000000', stepSize: '0.00001000', minNotional: '5.00000000' });
    expect(out[1]).toMatchObject({ symbol: 'OLDUSDT', status: 'halted', tickSize: null });
  });

  it('parses a REST kline row', () => {
    const row: RawKlineRow = [1700000000000, '1', '2', '0.5', '1.5', '10', 1700000059999, '15', 7, '4', '6', '0'];
    expect(parseKlineRow('BTCUSDT', '1m', row)).toEqual({
      exchange: 'binance', symbol: 'BTCUSDT', interval: '1m', openTime: 1700000000000,
      open: '1', high: '2', low: '0.5', close: '1.5', volume: '10', quoteVolume: '15', trades: 7, takerBuyVolume: '4',
    });
  });

  it('keeps only closed ws klines', () => {
    const k = { t: 1, T: 2, i: '1m', o: '1', c: '2', h: '3', l: '0', v: '5', n: 3, q: '9', V: '2' };
    expect(parseWsKline({ e: 'kline', s: 'ETHUSDT', k: { ...k, x: false } })).toBeNull();
    expect(parseWsKline({ e: 'kline', s: 'ETHUSDT', k: { ...k, x: true } })).toMatchObject({ symbol: 'ETHUSDT', openTime: 1, close: '2' });
  });

  it('maps buyer-is-maker to a sell aggressor', () => {
    const base = { e: 'aggTrade' as const, s: 'BTCUSDT', a: 42, p: '100', q: '0.1', T: 5 };
    expect(parseWsAggTrade({ ...base, m: true }).side).toBe('sell');
    expect(parseWsAggTrade({ ...base, m: false })).toMatchObject({ side: 'buy', tradeId: '42', ts: 5 });
  });

  it('parses a 24hr ticker event, tolerating missing bid/ask', () => {
    const t = parseWsTicker({ e: '24hrTicker', E: 9, s: 'BTCUSDT', P: '1.5', c: '100', h: '110', l: '90', v: '5', q: '500' });
    expect(t).toMatchObject({ symbol: 'BTCUSDT', ts: 9, last: '100', bid: null, ask: null, changePct: '1.5', volumeQuote: '500' });
  });

  it('extracts the symbol from a stream name', () => {
    expect(symbolFromStream('btcusdt@depth20@1000ms')).toBe('BTCUSDT');
  });
});
