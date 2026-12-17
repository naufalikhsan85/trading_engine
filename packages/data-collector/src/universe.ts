import type { CrossVenuePair, SymbolInfo } from '@algo/contracts';

/**
 * Focus entries are explicit symbols (`BTCUSDT`, `btc_idr`) or `BASE:BTC`, which expands to
 * both venues' pair for that asset. With `overlap`, every asset listed on both venues is in
 * focus: those are the ones that can be read on Binance and executed on Indodax.
 */
export function expandFocus(entries: Set<string>, overlap: boolean, pairs: CrossVenuePair[]): Set<string> {
  const out = new Set<string>();
  const bases = new Map(pairs.map((p) => [p.base, p]));
  for (const e of entries) {
    if (e.toUpperCase().startsWith('BASE:')) {
      const p = bases.get(e.slice(5).toUpperCase());
      if (p) {
        out.add(p.binance);
        out.add(p.indodax);
      }
    } else {
      out.add(e);
    }
  }
  if (overlap) {
    for (const p of pairs) {
      out.add(p.binance);
      out.add(p.indodax);
    }
  }
  return out;
}

/**
 * `wanted` is either `['ALL']` (every trading pair whose quote is in `quotes`) or an
 * explicit list, which is taken as-is and ignores the quote filter.
 */
export function selectSymbols(all: SymbolInfo[], wanted: string[], quotes: string[]): SymbolInfo[] {
  const trading = all.filter((s) => s.status === 'trading');
  if (wanted.includes('ALL')) return trading.filter((s) => quotes.includes(s.quote.toLowerCase()) || quotes.includes(s.quote));
  const set = new Set(wanted);
  return trading.filter((s) => set.has(s.symbol));
}

export function sameSymbols(a: SymbolInfo[], b: SymbolInfo[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a.map((s) => s.symbol));
  return b.every((s) => set.has(s.symbol));
}
