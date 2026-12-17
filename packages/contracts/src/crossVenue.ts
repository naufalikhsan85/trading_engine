import type { SymbolInfo } from './market.js';

/** An asset quoted in USDT on Binance (data venue) and in IDR on Indodax (execution venue). */
export interface CrossVenuePair {
  base: string;
  binance: string;
  indodax: string;
}

/** Trading USDT pairs on Binance matched by base asset to trading IDR pairs on Indodax. */
export function crossVenuePairs(binance: SymbolInfo[], indodax: SymbolInfo[]): CrossVenuePair[] {
  const idr = new Map<string, string>();
  for (const s of indodax) {
    if (s.status === 'trading' && s.quote.toLowerCase() === 'idr') idr.set(s.base.toLowerCase(), s.symbol);
  }
  const out: CrossVenuePair[] = [];
  for (const s of binance) {
    if (s.status !== 'trading' || s.quote.toUpperCase() !== 'USDT') continue;
    const ind = idr.get(s.base.toLowerCase());
    if (ind) out.push({ base: s.base.toUpperCase(), binance: s.symbol, indodax: ind });
  }
  return out.sort((a, b) => a.base.localeCompare(b.base));
}

/** USDT perpetual for a spot base: plain, or the 1000x / 1000000x contract Binance lists for low-priced coins. */
export function perpSymbolFor(base: string, perps: ReadonlySet<string>): string | null {
  const b = base.toUpperCase();
  return [`${b}USDT`, `1000${b}USDT`, `1000000${b}USDT`].find((s) => perps.has(s)) ?? null;
}
