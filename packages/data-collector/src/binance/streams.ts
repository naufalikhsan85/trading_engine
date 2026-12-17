export const TICKER_ALL_STREAM = '!ticker_1d@arr';

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Stream groups, one WebSocket connection each. All symbols get live 1m klines; focus
 * symbols also get aggTrade and 20-level partial depth. The all-symbol ticker array
 * stream has its own connection. Streams ride in the URL, so no control messages are
 * sent (Binance allows only 5 incoming messages per second per connection).
 */
export function buildStreamGroups(symbols: string[], focus: Set<string>, maxPerConn = 150): string[][] {
  const streams: string[] = [];
  for (const s of symbols) streams.push(`${s.toLowerCase()}@kline_1m`);
  for (const s of symbols) {
    if (!focus.has(s)) continue;
    streams.push(`${s.toLowerCase()}@aggTrade`, `${s.toLowerCase()}@depth20@1000ms`);
  }
  return [[TICKER_ALL_STREAM], ...chunk(streams, maxPerConn)];
}

export function streamUrl(wsBase: string, streams: string[]): string {
  return `${wsBase}/stream?streams=${streams.map(encodeURIComponent).join('/')}`;
}
