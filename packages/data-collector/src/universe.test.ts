import { describe, expect, it } from 'vitest';
import type { SymbolInfo } from '@algo/contracts';
import { parseConfig } from './config.js';
import { selectSymbols } from './universe.js';

const sym = (symbol: string, quote: string, status: SymbolInfo['status'] = 'trading'): SymbolInfo => ({
  exchange: 'binance', symbol, base: 'X', quote, status, tickSize: null, stepSize: null, minNotional: null, updatedAt: 0,
});

describe('selectSymbols', () => {
  const all = [sym('BTCUSDT', 'USDT'), sym('ETHBTC', 'BTC'), sym('OLDUSDT', 'USDT', 'halted')];

  it('ALL keeps trading pairs of the wanted quotes', () => {
    expect(selectSymbols(all, ['ALL'], ['USDT']).map((s) => s.symbol)).toEqual(['BTCUSDT']);
  });

  it('an explicit list ignores the quote filter but still drops halted pairs', () => {
    expect(selectSymbols(all, ['ETHBTC', 'OLDUSDT'], ['USDT']).map((s) => s.symbol)).toEqual(['ETHBTC']);
  });
});

describe('parseConfig', () => {
  it('normalises symbol case and focus entries per exchange', () => {
    const c = parseConfig({
      DATABASE_URL: 'postgres://x',
      MARKETDATA_BINANCE_SYMBOLS: 'btcusdt,ethusdt',
      MARKETDATA_INDODAX_SYMBOLS: 'BTC_IDR',
      MARKETDATA_FOCUS_SYMBOLS: 'btcusdt,BTC_IDR',
    });
    expect(c.binance.symbols).toEqual(['BTCUSDT', 'ETHUSDT']);
    expect(c.indodax.symbols).toEqual(['btc_idr']);
    expect([...c.focus].sort()).toEqual(['BTCUSDT', 'btc_idr']);
  });

  it('rejects unknown intervals and exchanges, and an Indodax budget above the API limit', () => {
    expect(() => parseConfig({ DATABASE_URL: 'x', MARKETDATA_INTERVALS: '2m' })).toThrow(/interval/);
    expect(() => parseConfig({ DATABASE_URL: 'x', MARKETDATA_EXCHANGES: 'kraken' })).toThrow(/exchange/);
    expect(() => parseConfig({ DATABASE_URL: 'x', INDODAX_REQ_BUDGET_PER_MIN: '500' })).toThrow();
  });
});
