import { describe, expect, it } from 'vitest';
import type { SymbolInfo } from '@algo/contracts';
import { parseDepth, parseHistory, parsePairs, parseTickerAll, parseTrades, toMs } from './parsers.js';

describe('indodax parsers', () => {
  it('normalises seconds and milliseconds to ms', () => {
    expect(toMs(1_700_000_000)).toBe(1_700_000_000_000);
    expect(toMs('1700000000')).toBe(1_700_000_000_000);
    expect(toMs(1_700_000_000_123)).toBe(1_700_000_000_123);
  });

  it('parses pairs: ticker_id symbol, maintenance -> halted, increments joined', () => {
    const out = parsePairs(
      [
        { id: 'btcidr', ticker_id: 'btc_idr', base_currency: 'idr', traded_currency: 'btc', quantity_increment: '0.00000001', trade_min_base_currency: 50000, is_maintenance: 0 },
        { id: 'xyzidr', ticker_id: 'xyz_idr', base_currency: 'idr', traded_currency: 'xyz', is_maintenance: 1 },
      ],
      { btc_idr: '1000' },
      1,
    );
    expect(out[0]).toMatchObject({ symbol: 'btc_idr', base: 'btc', quote: 'idr', status: 'trading', tickSize: '1000', stepSize: '0.00000001', minNotional: '50000' });
    expect(out[1]).toMatchObject({ status: 'halted', tickSize: null });
  });

  it('parses ticker_all using vol_<base>/vol_<quote> and skips unknown pairs', () => {
    const symbols = new Map<string, SymbolInfo>([
      ['btc_idr', { exchange: 'indodax', symbol: 'btc_idr', base: 'btc', quote: 'idr', status: 'trading', tickSize: null, stepSize: null, minNotional: null, updatedAt: 0 }],
    ]);
    const out = parseTickerAll(
      {
        btc_idr: { high: '2', low: '1', vol_btc: '3', vol_idr: '300', last: '1.5', buy: '1.4', sell: '1.6', server_time: 1_700_000_000 },
        zzz_idr: { high: '2', low: '1', last: '1' },
      },
      symbols,
      5,
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ symbol: 'btc_idr', ts: 1_700_000_000_000, bid: '1.4', ask: '1.6', volumeBase: '3', volumeQuote: '300', changePct: null });
  });

  it('sorts depth best-first on both sides', () => {
    const d = parseDepth({ buy: [['100', '1'], ['102', '2'], ['101', '3']], sell: [['105', '1'], ['103', '1']] });
    expect(d.bids.map((l) => l[0])).toEqual(['102', '101', '100']);
    expect(d.asks.map((l) => l[0])).toEqual(['103', '105']);
  });

  it('maps trades and history rows', () => {
    expect(parseTrades('btc_idr', [{ date: '1700000000', price: '10', amount: '0.5', tid: '77', type: 'sell' }])[0]).toMatchObject({
      tradeId: '77', ts: 1_700_000_000_000, side: 'sell', symbol: 'btc_idr',
    });
    expect(parseHistory('btc_idr', '1h', [{ Time: 1_700_000_000, Open: 1, High: 2, Low: 0.5, Close: 1.5, Volume: 9 }])[0]).toMatchObject({
      openTime: 1_700_000_000_000, open: '1', close: '1.5', volume: '9', quoteVolume: null,
    });
  });
});
