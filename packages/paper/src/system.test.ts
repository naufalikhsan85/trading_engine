import { describe, expect, it } from 'vitest';
import type { LiveInfo } from './dashboard.js';
import type { LiveSnapshot } from './live.js';
import { keyRights, liveError, renderAccount, renderSystemBody, systemProblems } from './system.js';

const NOW = Date.parse('2026-12-14T08:00:00Z');
const snap = (over: Partial<LiveSnapshot> = {}): LiveSnapshot => ({
  version: 1,
  mode: 'shadow',
  at: NOW - 60_000,
  ok: true,
  error: null,
  lastOkAt: NOW - 60_000,
  clockDriftMs: 350,
  idr: { free: '1500000', hold: '250000' },
  assets: [{ asset: 'pepe', free: '100000', hold: '0', priceIdr: '0.07', valueIdr: '7000' }],
  equityIdr: '1757000',
  unpriced: [],
  keyFlags: { canTrade: true, canWithdraw: false, canWithdrawFiat: false },
  openOrders: [{ orderId: '1', clientOrderId: 'manual-1', pair: 'btc_idr', side: 'buy', price: '850000000', orderType: 'limit', submitTime: NOW - 3_600_000, amount: '250000', remain: '250000', unit: 'idr' }],
  shadow: [
    {
      at: NOW - 120_000, lane: 'vote', symbol: 'sol_idr', side: 'buy', reason: 'liq#3', paperQty: '0.4', limitPrice: '1100000', paperEquityIdr: '10000000', realEquityIdr: '1757000',
      realQty: '0.07', realNotionalIdr: '77000', verdict: 'would_send',
      request: { symbol: 'solidr', side: 'BUY', type: 'LIMIT', price: '1100000', quantity: '0.07', timeInForce: 'GTC', newClientOrderId: 'vote-2026-12-13-sol_idr-buy' },
    },
  ],
  lanes: ['vote'],
  ...over,
});
const live = (account: LiveSnapshot | null, mode: 'shadow' | 'off' = 'shadow'): LiveInfo => ({
  control: { paused: false, tickRequestId: null, flattenRequestId: null, log: [] },
  ack: { handledTick: null, handledFlatten: null, last: null },
  heartbeat: { at: NOW - 10_000, result: 'ok', vote: { result: 'ok' }, live: { mode } },
  disk: null,
  nonce: 'n',
  extras: { market: null, health: null, maker: null, events: [], account },
});

describe('real account panel (shadow mode)', () => {
  it('without a key: says how to connect, shows no numbers', () => {
    const h = renderAccount(null, 'off', NOW);
    expect(h).toContain('Akun Indodax asli');
    expect(h).toContain('Belum terhubung');
    expect(h).not.toContain('Rp');
  });

  it('connected: balances, coins, open orders and the would-be orders with their verdict', () => {
    const h = renderAccount(snap(), 'shadow', NOW);
    expect(h).toContain('Terhubung, hanya membaca');
    expect(h).toContain('Rp1.757.000');
    expect(h).toContain('Rp250.000 tertahan di order');
    expect(h).toContain('PEPE');
    expect(h).toContain('manual-1');
    expect(h).toContain('Beli 0,07 SOL');
    expect(h).toContain('Akan dikirim');
    expect(h).toContain('tidak bisa mengirim atau membatalkan order');
  });

  it('a failed read is a problem on the system page and keeps the last numbers, labelled as old', () => {
    const bad = snap({ ok: false, error: { code: 'invalid_credentials', message: 'Invalid credentials.' }, at: NOW - 30_000, lastOkAt: NOW - 3_600_000 });
    const h = renderAccount(bad, 'shadow', NOW);
    expect(h).toContain('kunci API ditolak bursa');
    expect(h).toContain('dari pembacaan 60 menit lalu');
    const probs = systemProblems(NOW, live(bad), null, null);
    expect(probs[0]).toEqual({ level: 'bad', text: expect.stringContaining('Akun Indodax asli tidak terbaca') });
    expect(renderSystemBody(NOW, live(bad), null, null)).toContain('Ada masalah');
  });

  it('clock drift over 2 s and an old read are warnings; healthy shadow mode adds none', () => {
    expect(systemProblems(NOW, live(snap()), null, null).map((p) => p.text).join()).not.toContain('Indodax');
    const p = systemProblems(NOW, live(snap({ clockDriftMs: -4200, at: NOW - 40 * 60_000 })), null, null).map((x) => x.text);
    expect(p).toContain('Akun Indodax asli terakhir terbaca 40 menit lalu.');
    expect(p.join()).toContain('selisih 4,2 detik');
  });

  it('a rejected key says the program stopped trying; a block says when it retries', () => {
    const stopped = renderAccount(snap({ ok: false, error: { code: 'bad_sign', message: 'Invalid credentials. Bad sign.' }, stopped: true, lastOkAt: null }), 'shadow', NOW);
    expect(stopped).toContain('kunci rahasia (secret) tidak cocok dengan kunci API');
    expect(stopped).toContain('berhenti mencoba');
    const held = renderAccount(snap({ ok: false, error: { code: 'http_403', message: '' }, retryAt: NOW + 3_600_000 }), 'shadow', NOW);
    expect(held).toContain('Dicoba lagi');
  });

  it('key rights in words; a key that can withdraw is flagged as a problem', () => {
    expect(keyRights({ canTrade: true, canWithdraw: false })).toBe('Izin kunci di bursa: lihat, trading, tanpa penarikan dana.');
    expect(keyRights({ canTrade: false })).toBe('Izin kunci di bursa: lihat, tanpa penarikan dana.');
    expect(renderAccount(snap(), 'shadow', NOW)).toContain('Izin kunci di bursa: lihat, trading, tanpa penarikan dana.');
    expect(systemProblems(NOW, live(snap()), null, null)).toEqual([]);
    const risky = systemProblems(NOW, live(snap({ keyFlags: { canTrade: true, canWithdraw: true } })), null, null);
    expect(risky[0]).toEqual({ level: 'bad', text: expect.stringContaining('izin penarikan dana') });
  });

  it('exchange error codes in plain words', () => {
    expect(liveError('http_403', '')).toContain('diblokir');
    expect(liveError('access_denied', '')).toContain('TAPI v2');
    expect(liveError('too_many_requests', '')).toContain('terlalu banyak');
    expect(liveError('odd_code', 'something')).toBe('odd_code: something');
  });
});
