import type { Logger } from 'pino';
import type { BookLevel, BookSnapshot } from '@algo/contracts';
import { buildBookSnapshot } from './bookStats.js';
import { EndpointBlockedError } from './http.js';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Order books of the most liquid IDR pairs OUTSIDE the focus list, one snapshot per pair every few minutes. The focus
 * pairs already get a book every 15 s; this widens the "Biaya nyata" report to every pair the strategy can pick, at a
 * cost of ~8 requests/min (the shared limiter still caps the total). A 403 stops the pass: never retried around.
 */
export interface WideBooksDeps {
  indodax: { depth(symbol: string): Promise<{ bids: BookLevel[]; asks: BookLevel[] }> };
  sink: { book(b: BookSnapshot): void };
  log: Logger;
  shouldStop: () => boolean;
  now?: () => number;
}

export interface WideBooksResult {
  pairs: number;
  errors: number;
  blocked: boolean;
}

export async function runWideBooks(deps: WideBooksDeps, symbols: readonly string[], gapMs = 1_000): Promise<WideBooksResult> {
  const now = deps.now ?? Date.now;
  const res: WideBooksResult = { pairs: 0, errors: 0, blocked: false };
  for (const sym of symbols) {
    if (deps.shouldStop()) return res;
    try {
      const { bids, asks } = await deps.indodax.depth(sym);
      if (bids.length > 0 && asks.length > 0) {
        deps.sink.book(buildBookSnapshot('indodax', sym, now(), bids, asks));
        res.pairs++;
      }
    } catch (err) {
      if (err instanceof EndpointBlockedError) {
        res.blocked = true;
        deps.log.warn({ err }, 'wide books: indodax refused (403); stopping this pass');
        return res;
      }
      res.errors++;
      deps.log.warn({ err, symbol: sym }, 'wide books: depth failed');
    }
    await sleep(gapMs);
  }
  return res;
}
