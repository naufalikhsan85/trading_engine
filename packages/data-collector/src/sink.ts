import type { BookSnapshot, Candle, FxRate, SymbolInfo, Ticker, Trade } from '@algo/contracts';

export interface MarketDataSink {
  fx(r: FxRate): void;
  symbols(rows: SymbolInfo[]): void;
  ticker(t: Ticker): void;
  candle(c: Candle): void;
  trade(t: Trade): void;
  book(b: BookSnapshot): void;
}
