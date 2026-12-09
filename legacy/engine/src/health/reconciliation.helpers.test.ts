import { describe, expect, it } from 'vitest';
import { extractBaseAsset } from './reconciliation.helpers.js';

describe('extractBaseAsset', () => {
  it('T059: derives the base asset from a Binance symbol', () => {
    expect(extractBaseAsset('BINANCE', 'BTCUSDT')).toBe('BTC');
    expect(extractBaseAsset('BINANCE', 'ETHUSDT')).toBe('ETH');
  });

  it('T059: derives the base asset from an Indodax pair symbol', () => {
    expect(extractBaseAsset('INDODAX', 'btc_idr')).toBe('BTC');
  });

  it('T059: throws for a Binance symbol that does not end with the quote asset', () => {
    expect(() => extractBaseAsset('BINANCE', 'BTCIDR')).toThrow();
  });
});
