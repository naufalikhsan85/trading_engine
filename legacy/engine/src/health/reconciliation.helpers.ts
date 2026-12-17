import type { ExchangeName } from '../shared/enums/exchange.js';
import { QUOTE_ASSET } from '../portfolio/constants.js';

/** Derives the base asset held for an open position from its trading pair symbol. */
export function extractBaseAsset(exchange: ExchangeName, symbol: string): string {
  if (exchange === 'INDODAX') {
    const [base] = symbol.split('_');
    if (!base) throw new Error(`invalid Indodax pair symbol: ${symbol}`);
    return base.toUpperCase();
  }

  const quote = QUOTE_ASSET[exchange];
  if (!symbol.endsWith(quote)) throw new Error(`cannot derive base asset from symbol: ${symbol}`);
  return symbol.slice(0, -quote.length);
}
