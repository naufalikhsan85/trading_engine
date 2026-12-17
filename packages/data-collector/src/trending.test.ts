import { describe, expect, it } from 'vitest';
import { TRENDING_BLOCK_MS, TRENDING_EVERY_MS, TrendingBlockedError, fetchTrending, parseTrending, runTrendingOnce } from './trending.js';

const sample = {
  coins: [
    { item: { symbol: 'BTC', name: 'Bitcoin', market_cap_rank: 1 } },
    { item: { symbol: 'GEN', name: 'GenLayer', market_cap_rank: 435 } },
    { item: { symbol: '', name: 'No symbol' } },
    { item: { symbol: 'NEW', name: 'Unranked', market_cap_rank: null } },
    null,
  ],
  categories: [{ name: 'Solana Meme' }, { name: '' }, { name: 'Layer 2 (L2)' }],
};

describe('parseTrending', () => {
  it('keeps ranked coins and categories, lower-cases symbols, skips malformed items', () => {
    const rows = parseTrending(sample, 1000);
    const coins = rows.filter((r) => r.kind === 'coin');
    expect(coins.map((c) => [c.rank, c.symbol, c.marketCapRank])).toEqual([[1, 'btc', 1], [2, 'gen', 435], [4, 'new', null]]);
    expect(rows.filter((r) => r.kind === 'category').map((c) => [c.rank, c.name])).toEqual([[1, 'Solana Meme'], [3, 'Layer 2 (L2)']]);
    expect(rows.every((r) => r.ts === 1000 && r.source === 'coingecko')).toBe(true);
  });
  it('never throws on garbage', () => {
    expect(parseTrending(null, 1)).toEqual([]);
    expect(parseTrending({ coins: 'x', categories: 5 }, 1)).toEqual([]);
  });
});

const reply = (status: number, body: unknown): typeof fetch => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('fetchTrending / runTrendingOnce', () => {
  it('refused (403/429) is a block, other failures are errors', async () => {
    await expect(fetchTrending(reply(429, {}))).rejects.toBeInstanceOf(TrendingBlockedError);
    await expect(fetchTrending(reply(500, {}))).rejects.toThrow(/HTTP 500/);
    expect((await fetchTrending(reply(200, sample), () => 5)).length).toBe(5);
  });
  const log = { info() {}, warn() {} } as never;
  const db = { insert: () => ({ values: () => ({ onConflictDoNothing: async () => {} }) }) } as never;
  it('next run in 6 h after success, 1 h after a refusal or failure', async () => {
    expect(await runTrendingOnce(db, log, reply(200, sample))).toBe(TRENDING_EVERY_MS);
    expect(await runTrendingOnce(db, log, reply(403, {}))).toBe(TRENDING_BLOCK_MS);
    expect(await runTrendingOnce(db, log, reply(500, {}))).toBe(TRENDING_BLOCK_MS);
  });
});
