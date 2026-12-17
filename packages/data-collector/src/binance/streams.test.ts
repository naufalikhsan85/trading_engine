import { describe, expect, it, vi } from 'vitest';
import type { Candle, Ticker, Trade, BookSnapshot, FxRate, SymbolInfo } from '@algo/contracts';
import type { MarketDataSink } from '../sink.js';
import { routeMessage } from './wsSource.js';
import { TICKER_ALL_STREAM, buildStreamGroups, chunk, streamUrl } from './streams.js';

describe('stream groups', () => {
  const symbols = Array.from({ length: 400 }, (_, i) => `S${i}USDT`);

  it('gives the ticker array stream its own connection and caps streams per connection', () => {
    const groups = buildStreamGroups(symbols, new Set(['S1USDT']), 150);
    expect(groups[0]).toEqual([TICKER_ALL_STREAM]);
    for (const g of groups) expect(g.length).toBeLessThanOrEqual(150);
    const flat = groups.flat();
    expect(flat.filter((s) => s.endsWith('@kline_1m'))).toHaveLength(400);
    expect(flat).toContain('s1usdt@aggTrade');
    expect(flat).toContain('s1usdt@depth20@1000ms');
    expect(flat.filter((s) => s.includes('aggTrade'))).toHaveLength(1);
  });

  it('builds a combined-stream URL', () => {
    expect(streamUrl('wss://x', ['a@kline_1m', '!ticker_1d@arr'])).toBe('wss://x/stream?streams=a%40kline_1m/!ticker_1d%40arr');
  });

  it('chunks evenly', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe('routeMessage', () => {
  const sink = {
    fx: vi.fn<(r: FxRate) => void>(),
    symbols: vi.fn<(r: SymbolInfo[]) => void>(),
    ticker: vi.fn<(t: Ticker) => void>(),
    candle: vi.fn<(c: Candle) => void>(),
    trade: vi.fn<(t: Trade) => void>(),
    book: vi.fn<(b: BookSnapshot) => void>(),
  } satisfies MarketDataSink;
  const universe = new Set(['BTCUSDT']);

  it('filters the ticker array to the universe', () => {
    routeMessage(
      TICKER_ALL_STREAM,
      [
        { e: '24hrTicker', E: 1, s: 'BTCUSDT', P: '1', c: '1', h: '1', l: '1', v: '1', q: '1' },
        { e: '24hrTicker', E: 1, s: 'DOGEBTC', P: '1', c: '1', h: '1', l: '1', v: '1', q: '1' },
      ],
      sink,
      universe,
      1,
    );
    expect(sink.ticker).toHaveBeenCalledTimes(1);
  });

  it('routes partial depth to a book snapshot named from the stream', () => {
    routeMessage('btcusdt@depth20@1000ms', { lastUpdateId: 1, bids: [['99', '2']], asks: [['101', '1']] }, sink, universe, 7);
    expect(sink.book).toHaveBeenCalledWith(expect.objectContaining({ symbol: 'BTCUSDT', ts: 7, spreadBps: '200.0000' }));
  });
});
