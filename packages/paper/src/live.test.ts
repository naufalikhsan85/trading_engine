import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { IndodaxApiError } from '@algo/executor';
import type { IndodaxAccountInfo, IndodaxOpenOrder } from '@algo/executor';
import { LIVE_FILE, SHADOW_LOG, liveCredsFromEnv, liveHoldMs, recordShadow, shadowLanesFromEnv, shadowOrders, syncAccount, writeSnapshot } from './live.js';
import type { LiveSnapshot } from './live.js';
import type { TickReport } from './state.js';

const info = (over: Partial<IndodaxAccountInfo> = {}): IndodaxAccountInfo => ({
  serverTime: 1_000_000,
  idr: { free: '1500000', hold: '0' },
  assets: new Map([
    ['pepe', { free: '100000', hold: '0' }],
    ['dust', { free: '3', hold: '0' }],
  ]),
  flags: { canTrade: false },
  ...over,
});
const fakeClient = (i: IndodaxAccountInfo | Error, orders: IndodaxOpenOrder[] = []) => ({
  getInfo: async () => {
    if (i instanceof Error) throw i;
    return i;
  },
  openOrders: async () => orders,
});
let clock = 1_000_100;
const now = () => clock;

describe('env', () => {
  it('needs both key and secret; shadow lanes default to the vote lane', () => {
    expect(liveCredsFromEnv({ INDODAX_API_KEY: 'k' })).toBeNull();
    expect(liveCredsFromEnv({ INDODAX_API_KEY: ' k ', INDODAX_API_SECRET: 's' })).toEqual({ key: 'k', secret: 's' });
    expect(shadowLanesFromEnv({})).toEqual(['vote']);
    expect(shadowLanesFromEnv({ LIVE_SHADOW_LANES: 'v2, vote' })).toEqual(['v2', 'vote']);
  });
});

describe('syncAccount', () => {
  it('values coins at IDR prices, lists unpriced dust, measures clock drift', async () => {
    clock = 1_000_100;
    const s = await syncAccount(fakeClient(info()), async () => new Map([['pepe', 0.07]]), now, null, ['vote']);
    expect(s.ok).toBe(true);
    expect(s.equityIdr).toBe('1507000');
    expect(s.unpriced).toEqual(['dust']);
    expect(s.assets.find((a) => a.asset === 'pepe')?.valueIdr).toBe('7000');
    expect(s.clockDriftMs).toBe(100);
    expect(s.lanes).toEqual(['vote']);
    expect(s.keyFlags).toEqual({ canTrade: false });
  });

  it('a failed read keeps the last known balances and reports the exchange error', async () => {
    const ok = await syncAccount(fakeClient(info()), async () => new Map(), now, null, ['vote']);
    const bad = await syncAccount(fakeClient(new IndodaxApiError('Invalid credentials.', 'invalid_credentials', 200)), async () => new Map(), now, ok, ['vote']);
    expect(bad.ok).toBe(false);
    expect(bad.error).toEqual({ code: 'invalid_credentials', message: 'Invalid credentials.' });
    expect(bad.idr).toEqual(ok.idr);
    expect(bad.lastOkAt).toBe(ok.lastOkAt);
    expect(bad.keyFlags).toEqual(ok.keyFlags);
  });
});

describe('liveHoldMs', () => {
  const failed = (code: string, message = ''): LiveSnapshot => ({
    version: 1, mode: 'shadow', at: 1, ok: false, error: { code, message }, lastOkAt: null, clockDriftMs: null, idr: null, assets: [], equityIdr: null, unpriced: [], openOrders: [], keyFlags: null, shadow: [], lanes: ['vote'],
  });
  it('a rejected key is never retried (until restart); a block or rate limit waits an hour; other errors retry next round', () => {
    expect(liveHoldMs(failed('bad_sign', 'Invalid credentials. Bad sign.'))).toBe(Infinity);
    expect(liveHoldMs(failed('invalid_credentials'))).toBe(Infinity);
    expect(liveHoldMs(failed('http_200', 'Invalid credentials. API not found'))).toBe(Infinity);
    expect(liveHoldMs(failed('access_denied'))).toBe(Infinity);
    expect(liveHoldMs(failed('http_403'))).toBe(3_600_000);
    expect(liveHoldMs(failed('too_many_requests'))).toBe(3_600_000);
    expect(liveHoldMs(failed('network'))).toBe(0);
    expect(liveHoldMs({ ...failed('x'), ok: true, error: null })).toBe(0);
  });
});

describe('shadowOrders', () => {
  const snap = (over: Partial<LiveSnapshot> = {}): LiveSnapshot => ({
    version: 1, mode: 'shadow', at: 1, ok: true, error: null, lastOkAt: 1, clockDriftMs: 0,
    idr: { free: '1500000', hold: '0' },
    assets: [{ asset: 'pepe', free: '100000', hold: '0', priceIdr: '0.07', valueIdr: '7000' }],
    equityIdr: '2000000', unpriced: [], openOrders: [], keyFlags: null, shadow: [], lanes: ['vote'], ...over,
  });
  const report = (actions: TickReport['actions']): TickReport => ({
    at: 1, asOf: '2026-12-13', regime: 'on', macroOk: true, tradeable: true, target: [], ranked: [], actions, warnings: [],
    equityIdr: '10000000', cashIdr: '10000000', reserveRatio: '1', cryptoAllocation: '0', positions: [], reconciled: true, mismatches: [],
  });
  const rules = new Map([
    ['sol_idr', { stepSize: '0.0001', minNotional: '10000' }],
    ['pepe_idr', { stepSize: '1', minNotional: '10000' }],
  ]);

  it('scales the paper order to the real equity and builds the exact trade request', () => {
    const [o] = shadowOrders(report([{ symbol: 'sol_idr', action: 'buy', reason: 'liq#3', qty: '0.4', price: '1100000', cid: 'vote-2026-12-13-sol_idr-buy' }]), 'vote', rules, snap(), 5, '0.002111');
    expect(o!.realQty).toBe('0.08'); // 0.4 x 2,000,000 / 10,000,000
    expect(o!.realNotionalIdr).toBe('88000');
    expect(o!.verdict).toBe('would_send');
    expect(o!.request).toEqual({ symbol: 'solidr', side: 'BUY', type: 'LIMIT', price: '1100000', quantity: '0.08', timeInForce: 'GTC', newClientOrderId: 'vote-2026-12-13-sol_idr-buy' });
  });

  it('below the exchange minimum, short of IDR, nothing to sell, no rules, no account data', () => {
    const small = shadowOrders(report([{ symbol: 'sol_idr', action: 'buy', reason: 'x', qty: '0.01', price: '1100000' }]), 'vote', rules, snap(), 5, '0.002')[0]!;
    expect(small.verdict).toBe('below_minimum');
    const poor = shadowOrders(report([{ symbol: 'sol_idr', action: 'buy', reason: 'x', qty: '4', price: '1100000' }]), 'vote', rules, snap({ idr: { free: '100000', hold: '0' } }), 5, '0.002')[0]!;
    expect(poor.verdict).toBe('insufficient_idr');
    expect(poor.request).toBeNull();
    const sellNone = shadowOrders(report([{ symbol: 'sol_idr', action: 'sell', reason: 'trail_stop', qty: '0.4', price: '1000000' }]), 'vote', rules, snap(), 5, '0.002')[0]!;
    expect(sellNone.verdict).toBe('insufficient_coin');
    expect(shadowOrders(report([{ symbol: 'abc_idr', action: 'buy', reason: 'x', qty: '1', price: '100' }]), 'vote', rules, snap(), 5, '0.002')[0]!.verdict).toBe('no_market_rules');
    expect(shadowOrders(report([{ symbol: 'sol_idr', action: 'buy', reason: 'x', qty: '1', price: '100' }]), 'vote', rules, snap({ ok: false }), 5, '0.002')[0]!.verdict).toBe('no_account_data');
  });

  it('a sell never exceeds the real holding; rejected/skipped actions are ignored', () => {
    const out = shadowOrders(
      report([
        { symbol: 'pepe_idr', action: 'sell', reason: 'trail_stop', qty: '5000000', price: '0.07', cid: 'vote-2026-12-13-pepe_idr-sell' },
        { symbol: 'sol_idr', action: 'buy_rejected', reason: 'risk' },
        { symbol: 'sol_idr', action: 'buy_skipped', reason: 'BELOW_MIN_NOTIONAL' },
      ]),
      'vote', rules, snap({ assets: [{ asset: 'pepe', free: '300000', hold: '0', priceIdr: '0.07', valueIdr: '21000' }] }), 5, '0.002',
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.realQty).toBe('300000');
    expect(out[0]!.verdict).toBe('would_send');
    expect(out[0]!.request).toMatchObject({ side: 'SELL', quantity: '300000' });
  });
});

describe('files', () => {
  it('snapshot written atomically; shadow orders appended to the log and kept newest first', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-'));
    const s: LiveSnapshot = { version: 1, mode: 'shadow', at: 1, ok: true, error: null, lastOkAt: 1, clockDriftMs: 0, idr: null, assets: [], equityIdr: '0', unpriced: [], openOrders: [], keyFlags: null, shadow: [], lanes: ['vote'] };
    const o = (sym: string) => ({ at: 1, lane: 'vote' as const, symbol: sym, side: 'buy' as const, reason: '', paperQty: '1', limitPrice: '1', paperEquityIdr: '1', realEquityIdr: '0', realQty: '0', realNotionalIdr: '0', verdict: 'below_minimum' as const, request: null });
    const s2 = recordShadow(dir, recordShadow(dir, s, [o('a_idr')]), [o('b_idr'), o('c_idr')]);
    expect(s2.shadow.map((x) => x.symbol)).toEqual(['c_idr', 'b_idr', 'a_idr']);
    expect(fs.readFileSync(path.join(dir, SHADOW_LOG), 'utf8').trim().split('\n')).toHaveLength(3);
    writeSnapshot(dir, s2);
    expect(JSON.parse(fs.readFileSync(path.join(dir, LIVE_FILE), 'utf8')).shadow).toHaveLength(3);
    expect(fs.existsSync(path.join(dir, `${LIVE_FILE}.tmp`))).toBe(false);
  });
});
