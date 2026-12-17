import type { Logger } from 'pino';
import { mdTrending } from '@algo/contracts';
import type { Db } from './db.js';

/**
 * "What is trending" snapshots from CoinGecko's public /search/trending (no key; refreshes every few minutes).
 * Information only: stored so that, after months, we can test whether attention leads or lags price. Nothing
 * here feeds a trading decision. A 403/429 means "stop asking": the next attempt waits an hour.
 */
export interface TrendingRow {
  source: string;
  ts: number;
  kind: 'coin' | 'category';
  rank: number;
  symbol: string;
  name: string;
  marketCapRank: number | null;
}

export const TRENDING_SOURCE = 'coingecko';
export const TRENDING_URL = 'https://api.coingecko.com/api/v3/search/trending';

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Parses the CoinGecko payload; anything malformed is skipped, never thrown. */
export function parseTrending(json: unknown, ts: number): TrendingRow[] {
  const out: TrendingRow[] = [];
  const j = (json ?? {}) as { coins?: unknown; categories?: unknown };
  if (Array.isArray(j.coins)) {
    j.coins.forEach((c, i) => {
      const it = ((c ?? {}) as { item?: Record<string, unknown> }).item;
      const symbol = str(it?.symbol).toLowerCase();
      if (!it || !symbol) return;
      const mc = Number(it.market_cap_rank);
      out.push({ source: TRENDING_SOURCE, ts, kind: 'coin', rank: i + 1, symbol, name: str(it.name) || symbol, marketCapRank: Number.isInteger(mc) && mc > 0 ? mc : null });
    });
  }
  if (Array.isArray(j.categories)) {
    j.categories.forEach((c, i) => {
      const name = str((c as { name?: unknown } | null)?.name);
      if (name) out.push({ source: TRENDING_SOURCE, ts, kind: 'category', rank: i + 1, symbol: name.toLowerCase(), name, marketCapRank: null });
    });
  }
  return out;
}

export class TrendingBlockedError extends Error {}

export async function fetchTrending(fetchImpl: typeof fetch = fetch, now: () => number = Date.now): Promise<TrendingRow[]> {
  const res = await fetchImpl(TRENDING_URL, { headers: { Accept: 'application/json', 'User-Agent': 'market-data-collector' }, signal: AbortSignal.timeout(20_000) });
  if (res.status === 403 || res.status === 429) throw new TrendingBlockedError(`trending refused: HTTP ${res.status}`);
  if (!res.ok) throw new Error(`trending HTTP ${res.status}`);
  return parseTrending(await res.json(), now());
}

export async function saveTrending(db: Db, rows: TrendingRow[]): Promise<void> {
  if (rows.length === 0) return;
  await db.insert(mdTrending).values(rows).onConflictDoNothing();
}

export const TRENDING_EVERY_MS = 6 * 3_600_000;
export const TRENDING_BLOCK_MS = 3_600_000;

/** Runs one snapshot now and returns the delay until the next one. */
export async function runTrendingOnce(db: Db, log: Logger, fetchImpl: typeof fetch = fetch, now: () => number = Date.now): Promise<number> {
  try {
    const rows = await fetchTrending(fetchImpl, now);
    await saveTrending(db, rows);
    log.info({ coins: rows.filter((r) => r.kind === 'coin').length, categories: rows.filter((r) => r.kind === 'category').length }, 'trending snapshot saved');
    return TRENDING_EVERY_MS;
  } catch (err) {
    if (err instanceof TrendingBlockedError) {
      log.warn('trending: source refused us, waiting an hour');
      return TRENDING_BLOCK_MS;
    }
    log.warn({ err }, 'trending snapshot failed, retrying in an hour');
    return TRENDING_BLOCK_MS;
  }
}
