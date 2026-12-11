import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { readControl } from './control.js';
import { checkBasic, controlRequestAllowed, startServer } from './serve.js';

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const auth = { user: 'ops', passSha256: sha('s3cret-pass') };
const hdr = (u: string, p: string) => `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`;

describe('checkBasic', () => {
  it('accepts only the right user and password; fails closed on junk', () => {
    expect(checkBasic(hdr('ops', 's3cret-pass'), auth)).toBe(true);
    expect(checkBasic(hdr('ops', 'wrong'), auth)).toBe(false);
    expect(checkBasic(hdr('root', 's3cret-pass'), auth)).toBe(false);
    expect(checkBasic(undefined, auth)).toBe(false);
    expect(checkBasic('Bearer abc', auth)).toBe(false);
    expect(checkBasic('Basic !!!', auth)).toBe(false);
    expect(checkBasic(hdr('ops', ''), auth)).toBe(false);
  });
});

describe('controlRequestAllowed', () => {
  it('needs the custom header, JSON, and a matching Origin if present', () => {
    const ok = { 'x-paper-control': '1', 'content-type': 'application/json', host: 'a.test' };
    expect(controlRequestAllowed(ok)).toBe(true);
    expect(controlRequestAllowed({ ...ok, origin: 'https://a.test' })).toBe(true);
    expect(controlRequestAllowed({ ...ok, origin: 'https://evil.test' })).toBe(false);
    expect(controlRequestAllowed({ ...ok, 'x-paper-control': undefined })).toBe(false);
    expect(controlRequestAllowed({ ...ok, 'content-type': 'text/plain' })).toBe(false);
  });
});

describe('server', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-serve-'));
  const ctl = path.join(dir, 'ctl');
  fs.mkdirSync(ctl);
  fs.writeFileSync(path.join(dir, 'paper-state.json'), JSON.stringify({ version: 1, ledgerEvents: [{ type: 'deposit', idr: '10000000' }], journal: [], venue: {}, stops: {}, lastAsOf: null, day: null, reports: [] }));
  const srv = startServer({ dataDir: dir, ctlDir: ctl, port: 0, auth });
  const port = (srv.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const A = { Authorization: hdr('ops', 's3cret-pass') };
  afterAll(() => srv.close());

  it('401 without credentials, 200 with them, CSP nonce + security headers, /healthz open', async () => {
    expect((await fetch(`${base}/`)).status).toBe(401);
    const ok = await fetch(`${base}/`, { headers: A });
    expect(ok.status).toBe(200);
    const html = await ok.text();
    expect(html).toContain('Paper trading Indodax');
    expect(html).toContain('Kontrol akun simulasi');
    const nonce = /nonce="([^"]+)"/.exec(html)?.[1];
    expect(nonce).toBeTruthy();
    expect(ok.headers.get('content-security-policy')).toContain(`'nonce-${nonce}'`);
    expect(ok.headers.get('x-frame-options')).toBe('DENY');
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
    expect((await fetch(`${base}/paper-state.json`, { headers: A })).status).toBe(404);
    expect((await fetch(`${base}/fragment`, { headers: A })).status).toBe(200);
    const sys = await fetch(`${base}/system`, { headers: A });
    expect(sys.status).toBe(200);
    expect(await sys.text()).toContain('aria-current="page">Sistem');
    expect(await (await fetch(`${base}/fragment?page=system`, { headers: A })).text()).toContain('Catatan kejadian');
    expect((await fetch(`${base}/system`)).status).toBe(401);
    expect((await fetch(`${base}/nope`, { headers: A })).status).toBe(404);
  });

  it('control: needs auth + CSRF header; pause/resume/tick/flatten are written; unknown actions rejected', async () => {
    const post = (action: unknown, extra: Record<string, string> = {}) =>
      fetch(`${base}/api/control`, { method: 'POST', headers: { ...A, 'Content-Type': 'application/json', 'X-Paper-Control': '1', ...extra }, body: JSON.stringify({ action }) });
    expect((await fetch(`${base}/api/control`, { method: 'POST', body: '{}' })).status).toBe(401);
    expect((await fetch(`${base}/api/control`, { method: 'POST', headers: { ...A, 'Content-Type': 'application/json' }, body: '{"action":"pause"}' })).status).toBe(403);
    expect((await post('pause', { Origin: 'https://evil.test' })).status).toBe(403);
    const r = await post('pause');
    expect(r.status).toBe(200);
    expect(readControl(ctl).paused).toBe(true);
    await new Promise((r2) => setTimeout(r2, 2100));
    expect((await post('shutdown')).status).toBe(400);
    await new Promise((r2) => setTimeout(r2, 2100));
    expect((await post('flatten')).status).toBe(200);
    expect(readControl(ctl).flattenRequestId).toBeTruthy();
    expect(readControl(ctl).paused).toBe(true);
  });

  it('refuses to start without credentials', () => {
    expect(() => startServer({ dataDir: dir, ctlDir: ctl, port: 0, auth: { user: '', passSha256: 'x' } })).toThrow(/refusing/);
  });
});

describe('login throttling', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-throttle-'));
  const ctl = path.join(dir, 'ctl');
  fs.mkdirSync(ctl);
  fs.writeFileSync(path.join(dir, 'paper-state.json'), JSON.stringify({ version: 1, ledgerEvents: [{ type: 'deposit', idr: '1' }], journal: [], venue: {}, stops: {}, lastAsOf: null, day: null, reports: [] }));
  const srv = startServer({ dataDir: dir, ctlDir: ctl, port: 0, auth });
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  afterAll(() => srv.close());

  it('anonymous challenges never lock anyone out; only bad credentials count, per forwarded client', async () => {
    for (let i = 0; i < 12; i++) expect((await fetch(`${base}/`)).status).toBe(401);
    expect((await fetch(`${base}/`, { headers: { Authorization: hdr('ops', 's3cret-pass') } })).status).toBe(200);
    for (let i = 0; i < 5; i++) expect((await fetch(`${base}/`, { headers: { Authorization: hdr('ops', 'bad'), 'X-Forwarded-For': '10.0.0.9' } })).status).toBe(401);
    expect((await fetch(`${base}/`, { headers: { Authorization: hdr('ops', 's3cret-pass'), 'X-Forwarded-For': '10.0.0.9' } })).status).toBe(429);
    // a different client is unaffected
    expect((await fetch(`${base}/`, { headers: { Authorization: hdr('ops', 's3cret-pass'), 'X-Forwarded-For': '10.0.0.10' } })).status).toBe(200);
  });
});

describe('extra panels and export', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-panels-'));
  const ctl = path.join(dir, 'ctl');
  fs.mkdirSync(ctl);
  fs.writeFileSync(path.join(dir, 'paper-state.json'), JSON.stringify({ version: 1, ledgerEvents: [{ id: 'd', at: 1, type: 'deposit', idr: '10' }, { id: 'b', at: 2, type: 'buy_fill', symbol: 'x_idr', qty: '1', price: '5', feeIdr: '0.1' }], journal: [], venue: {}, stops: {}, lastAsOf: null, day: null, reports: [] }));
  const srv = startServer({ dataDir: dir, ctlDir: ctl, port: 0, auth });
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  afterAll(() => srv.close());
  it('serves the history panel and the fills CSV only to authenticated users', async () => {
    expect((await fetch(`${base}/export/fills.csv`)).status).toBe(401);
    const r = await fetch(`${base}/export/fills.csv`, { headers: { Authorization: hdr('ops', 's3cret-pass') } });
    expect(r.status).toBe(200);
    expect(await r.text()).toContain('x_idr,buy,1,5,0.10');
    const page = await (await fetch(`${base}/`, { headers: { Authorization: hdr('ops', 's3cret-pass') } })).text();
    expect(page).toContain('Laba-rugi dan transaksi');
    const sys = await (await fetch(`${base}/system`, { headers: { Authorization: hdr('ops', 's3cret-pass') } })).text();
    expect(sys).toContain('Riset order maker');
    expect(sys).toContain('Kesehatan data');
  });
});

describe('second lane', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-lanes-'));
  const ctl = path.join(dir, 'ctl');
  fs.mkdirSync(ctl);
  const state = (sym: string) => JSON.stringify({ version: 1, ledgerEvents: [{ id: 'd', at: 1, type: 'deposit', idr: '10' }, { id: 'b', at: 2, type: 'buy_fill', symbol: sym, qty: '1', price: '5', feeIdr: '0.1' }], journal: [], venue: {}, stops: {}, lastAsOf: null, day: null, reports: [] });
  fs.writeFileSync(path.join(dir, 'paper-state.json'), state('v2only_idr'));
  fs.writeFileSync(path.join(dir, 'vote-state.json'), state('voteonly_idr'));
  const srv = startServer({ dataDir: dir, ctlDir: ctl, port: 0, auth });
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const A = { Authorization: hdr('ops', 's3cret-pass') };
  afterAll(() => srv.close());
  it('/vote serves the vote account (page, fragment, CSV); the old ?lane=vote link redirects; anything else falls back to V2', async () => {
    expect(await (await fetch(`${base}/export/fills.csv?lane=vote`, { headers: A })).text()).toContain('voteonly_idr');
    expect(await (await fetch(`${base}/export/fills.csv`, { headers: A })).text()).toContain('v2only_idr');
    expect(await (await fetch(`${base}/export/fills.csv?lane=../../etc`, { headers: A })).text()).toContain('v2only_idr');
    const old = await fetch(`${base}/?lane=vote`, { headers: A, redirect: 'manual' });
    expect(old.status).toBe(302);
    expect(old.headers.get('location')).toBe('/vote');
    const page = await (await fetch(`${base}/vote`, { headers: A })).text();
    expect(page).toContain('aria-current="page"><span class="lw">Strategi </span>Vote');
    expect(page).toContain('data-page="vote"');
    expect(page).toContain("'/fragment?page='");
    expect(await (await fetch(`${base}/fragment?page=vote`, { headers: A })).text()).toContain('VOTEONLY');
    expect(await (await fetch(`${base}/fragment?page=v2`, { headers: A })).text()).toContain('V2ONLY');
  });
  it('/charts: behind auth, script-free CSP, placeholder until the daemon wrote the data, then one chart per pair', async () => {
    expect((await fetch(`${base}/charts`)).status).toBe(401);
    const r0 = await fetch(`${base}/charts`, { headers: A });
    expect(r0.status).toBe(200);
    expect(r0.headers.get('content-security-policy')).not.toContain('script-src');
    expect(await r0.text()).toContain('Grafik belum tersedia');
    const t = Date.UTC(2026, 11, 1);
    const pair = (symbol: string, role: string) => ({ symbol, role, t: [t, t + 86_400_000], o: [10, 11], h: [12, 12], l: [9, 10], c: [11, 11.5], votes: [2, 3], lines: {}, trail: null });
    fs.writeFileSync(path.join(dir, 'vote-charts.json'), JSON.stringify({ version: 1, builtAt: t, asOf: t + 86_400_000, regime: [], pairs: [pair('btc_idr', 'benchmark'), pair('voteonly_idr', 'universe')] }));
    const html = await (await fetch(`${base}/charts`, { headers: A })).text();
    expect(html.match(/<svg class="cs"/g)).toHaveLength(2);
    expect(html).toContain('VOTEONLY');
    expect(html).toContain('aria-current="page">Grafik');
  });
});
