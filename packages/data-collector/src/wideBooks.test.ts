import { describe, expect, it, vi } from 'vitest';
import type { BookLevel, BookSnapshot } from '@algo/contracts';
import { EndpointBlockedError } from './http.js';
import { runWideBooks } from './wideBooks.js';

const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn() } as never;
const book = (): { bids: BookLevel[]; asks: BookLevel[] } => ({ bids: [['99', '1']], asks: [['100', '1']] });

describe('runWideBooks', () => {
  it('stores one snapshot per pair', async () => {
    const got: BookSnapshot[] = [];
    const r = await runWideBooks({ indodax: { depth: async () => book() }, sink: { book: (b) => got.push(b) }, log, shouldStop: () => false, now: () => 5 }, ['a_idr', 'b_idr'], 0);
    expect(r).toEqual({ pairs: 2, errors: 0, blocked: false });
    expect(got.map((b) => b.symbol)).toEqual(['a_idr', 'b_idr']);
    expect(got[0]!.exchange).toBe('indodax');
    expect(got[0]!.ts).toBe(5);
  });
  it('skips empty books and counts a failed pair without stopping the pass', async () => {
    const got: BookSnapshot[] = [];
    const depth = vi.fn(async (s: string) => {
      if (s === 'bad_idr') throw new Error('boom');
      return s === 'empty_idr' ? { bids: [], asks: [] } : book();
    });
    const r = await runWideBooks({ indodax: { depth }, sink: { book: (b) => got.push(b) }, log, shouldStop: () => false }, ['bad_idr', 'empty_idr', 'ok_idr'], 0);
    expect(r).toEqual({ pairs: 1, errors: 1, blocked: false });
    expect(got.map((b) => b.symbol)).toEqual(['ok_idr']);
  });
  it('stops the whole pass on a 403 and never retries', async () => {
    const depth = vi.fn(async () => {
      throw new EndpointBlockedError('blocked');
    });
    const r = await runWideBooks({ indodax: { depth }, sink: { book: () => {} }, log, shouldStop: () => false }, ['a_idr', 'b_idr'], 0);
    expect(r.blocked).toBe(true);
    expect(depth).toHaveBeenCalledTimes(1);
  });
  it('honours shouldStop', async () => {
    const depth = vi.fn(async () => book());
    const r = await runWideBooks({ indodax: { depth }, sink: { book: () => {} }, log, shouldStop: () => true }, ['a_idr'], 0);
    expect(r.pairs).toBe(0);
    expect(depth).not.toHaveBeenCalled();
  });
});
