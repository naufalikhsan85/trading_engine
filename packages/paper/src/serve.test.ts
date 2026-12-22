import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { readControl } from './control.js';
import { SESSION_COOKIE, checkBasic, controlRequestAllowed, createSession, sameOrigin, sessionExpiry, startServer } from './serve.js';
import { safeNext } from './login.js';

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

  it('signed out: pages go to /login (never a browser login box), data gets 401; Basic still works for scripts', async () => {
    const anon = await fetch(`${base}/`, { redirect: 'manual' });
    expect(anon.status).toBe(303);
    expect(anon.headers.get('location')).toBe('/login?next=%2F');
    expect(anon.headers.get('www-authenticate')).toBeNull();
    const fr = await fetch(`${base}/fragment`);
    expect(fr.status).toBe(401);
    expect(fr.headers.get('www-authenticate')).toBeNull();
    const ok = await fetch(`${base}/`, { headers: A });
    expect(ok.status).toBe(200);
    const html = await ok.text();
    expect(html).toContain('action="/logout"');
    expect(ok.headers.get('content-security-policy')).toContain("form-action 'self'");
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
    expect((await fetch(`${base}/system`, { redirect: 'manual' })).headers.get('location')).toBe('/login?next=%2Fsystem');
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

  it('anonymous visits never lock anyone out; only bad credentials count, per forwarded client', async () => {
    for (let i = 0; i < 12; i++) expect((await fetch(`${base}/`, { redirect: 'manual' })).status).toBe(303);
    expect((await fetch(`${base}/`, { headers: { Authorization: hdr('ops', 's3cret-pass') } })).status).toBe(200);
    for (let i = 0; i < 5; i++) expect((await fetch(`${base}/`, { redirect: 'manual', headers: { Authorization: hdr('ops', 'bad'), 'X-Forwarded-For': '10.0.0.9' } })).status).toBe(303);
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
  fs.writeFileSync(path.join(dir, 'vote4h-state.json'), state('vote4honly_idr'));
  fs.writeFileSync(path.join(dir, 'dip-state.json'), state('diponly_idr'));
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
  it('/vote4h serves the 4-hour experiment account on its own page, fragment and CSV, and the daily lanes stay apart', async () => {
    const page = await (await fetch(`${base}/vote4h`, { headers: A })).text();
    expect(page).toContain('data-page="vote4h"');
    expect(page).toContain('VOTE4HONLY');
    expect(page).not.toContain('VOTEONLY ');
    expect(await (await fetch(`${base}/fragment?page=vote4h`, { headers: A })).text()).toContain('VOTE4HONLY');
    expect(await (await fetch(`${base}/export/fills.csv?lane=vote4h`, { headers: A })).text()).toContain('vote4honly_idr');
    expect(await (await fetch(`${base}/export/fills.csv?lane=vote`, { headers: A })).text()).not.toContain('vote4honly_idr');
  });
  it('/dip serves the dip experiment account on its own page, fragment and CSV', async () => {
    const page = await (await fetch(`${base}/dip`, { headers: A })).text();
    expect(page).toContain('data-page="dip"');
    expect(page).toContain('DIPONLY');
    expect(await (await fetch(`${base}/fragment?page=dip`, { headers: A })).text()).toContain('DIPONLY');
    expect(await (await fetch(`${base}/export/fills.csv?lane=dip`, { headers: A })).text()).toContain('diponly_idr');
    expect(await (await fetch(`${base}/export/fills.csv?lane=vote`, { headers: A })).text()).not.toContain('diponly_idr');
  });
  it('/reality: behind auth, script-free, placeholder first and then the report', async () => {
    expect((await fetch(`${base}/reality`, { redirect: 'manual' })).status).toBe(303);
    const r0 = await fetch(`${base}/reality`, { headers: A });
    expect(r0.status).toBe(200);
    expect(r0.headers.get('content-security-policy')).not.toContain('script-src');
    expect(await r0.text()).toContain('Belum ada data biaya');
    const sz = (n: number) => ({ size: n, buyMed: 2, buyP90: 4, sellMed: 3, sellP90: 5, overAssumed: 0, thin: 0 });
    fs.writeFileSync(path.join(dir, 'reality.json'), JSON.stringify({ version: 1, at: 1, from: 0, to: 1, skipped: 0, pairs: [{ pair: 'realonly_idr', samples: 50, spreadMedBps: 20, sizes: [sz(500000), sz(2500000), sz(10000000)] }] }));
    expect(await (await fetch(`${base}/reality`, { headers: A })).text()).toContain('REALONLY');
  });
  it('/charts: behind auth, nonce-only script CSP (no network), placeholder until the daemon wrote the data, then one chart per pair', async () => {
    expect((await fetch(`${base}/charts`, { redirect: 'manual' })).status).toBe(303);
    const r0 = await fetch(`${base}/charts`, { headers: A });
    expect(r0.status).toBe(200);
    expect(r0.headers.get('content-security-policy')).toMatch(/script-src 'nonce-[^']+'/);
    expect(r0.headers.get('content-security-policy')).not.toContain('connect-src');
    expect(await r0.text()).toContain('Grafik belum tersedia');
    const t = Date.UTC(2026, 11, 1);
    const pair = (symbol: string, role: string) => ({ symbol, role, t: [t, t + 86_400_000], o: [10, 11], h: [12, 12], l: [9, 10], c: [11, 11.5], votes: [2, 3], lines: {}, trail: null });
    fs.writeFileSync(path.join(dir, 'vote-charts.json'), JSON.stringify({ version: 1, builtAt: t, asOf: t + 86_400_000, regime: [], pairs: [pair('btc_idr', 'benchmark'), pair('voteonly_idr', 'universe')] }));
    const html = await (await fetch(`${base}/charts`, { headers: A })).text();
    expect(html.match(/<svg class="cs"/g)).toHaveLength(2);
    expect(html).toMatch(/<script nonce="[^"]+">/);
    expect(html).toContain('VOTEONLY');
    expect(html).toContain('aria-current="page">Grafik');
  });
});

describe('browser sign-in', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-login-'));
  const ctl = path.join(dir, 'ctl');
  fs.mkdirSync(ctl);
  fs.writeFileSync(path.join(dir, 'paper-state.json'), JSON.stringify({ version: 1, ledgerEvents: [{ type: 'deposit', idr: '10000000' }], journal: [], venue: {}, stops: {}, lastAsOf: null, day: null, reports: [] }));
  const srv = startServer({ dataDir: dir, ctlDir: ctl, port: 0, auth });
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  afterAll(() => srv.close());
  const login = (fields: Record<string, string>, headers: Record<string, string> = {}) =>
    fetch(`${base}/login`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields).toString() });
  const cookieOf = (r: Response) => (r.headers.get('set-cookie') ?? '').split(';')[0]!;

  it('the sign-in page is a real form (no script), with the target page carried along', async () => {
    const r = await fetch(`${base}/login?next=%2Fsystem`);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain('<form method="post" action="/login">');
    expect(html).toContain('name="next" value="/system"');
    expect(html).toContain('autocomplete="current-password"');
    expect(html).not.toContain('<script');
    expect(r.headers.get('content-security-policy')).toContain("form-action 'self'");
    expect(r.headers.get('content-security-policy')).not.toContain('script-src');
  });

  it('right password: a Secure, HttpOnly, SameSite=Strict session cookie and a redirect to the page asked for', async () => {
    const r = await login({ user: 'ops', pass: 's3cret-pass', next: '/system' });
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe('/system');
    const sc = r.headers.get('set-cookie') ?? '';
    expect(sc).toMatch(new RegExp(`^${SESSION_COOKIE}=\\d{13}\\.`));
    for (const attr of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/', 'Max-Age=604800']) expect(sc).toContain(attr);
    const c = cookieOf(r);
    expect((await fetch(`${base}/system`, { headers: { Cookie: c } })).status).toBe(200);
    expect((await fetch(`${base}/fragment`, { headers: { Cookie: c } })).status).toBe(200);
    // signed in: /login goes straight on
    expect((await fetch(`${base}/login?next=%2Fvote`, { redirect: 'manual', headers: { Cookie: c } })).headers.get('location')).toBe('/vote');
  });

  it('wrong password: the form again with a clear message and the name kept; never an open redirect', async () => {
    const r = await login({ user: 'ops', pass: 'nope', next: '//evil.test/x' }, { 'X-Forwarded-For': '10.1.0.1' });
    expect(r.status).toBe(401);
    const html = await r.text();
    expect(html).toContain('Nama pengguna atau kata sandi salah.');
    expect(html).toContain('value="ops"');
    expect(html).toContain('name="next" value="/"');
    expect(r.headers.get('set-cookie')).toBeNull();
    expect(safeNext('//evil.test')).toBe('/');
    expect(safeNext('/\\evil.test')).toBe('/');
    expect(safeNext('https://evil.test')).toBe('/');
    expect(safeNext('/logout')).toBe('/');
    expect(safeNext('/vote')).toBe('/vote');
    expect(safeNext('/fragment?page=system')).toBe('/fragment?page=system');
  });

  it('five wrong passwords lock that address for 10 minutes, even for the right one; others are unaffected', async () => {
    const ip = { 'X-Forwarded-For': '10.2.0.1' };
    for (let i = 0; i < 4; i++) expect((await login({ user: 'ops', pass: `bad${i}` }, ip)).status).toBe(401);
    const fifth = await login({ user: 'ops', pass: 'bad4' }, ip);
    expect(fifth.status).toBe(429);
    expect(await fifth.text()).toContain('Coba lagi dalam 10 menit');
    expect((await login({ user: 'ops', pass: 's3cret-pass' }, ip)).status).toBe(429);
    expect((await login({ user: 'ops', pass: 's3cret-pass' }, { 'X-Forwarded-For': '10.2.0.2' })).status).toBe(303);
  });

  it('cross-site posts are refused (sign-in and sign-out)', async () => {
    expect((await login({ user: 'ops', pass: 's3cret-pass' }, { Origin: 'https://evil.test' })).status).toBe(403);
    expect((await login({ user: 'ops', pass: 's3cret-pass' }, { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    expect((await fetch(`${base}/logout`, { method: 'POST', redirect: 'manual', headers: { Origin: 'https://evil.test' } })).status).toBe(403);
    expect((await fetch(`${base}/logout`, { redirect: 'manual' })).status).toBe(405);
    expect(sameOrigin({ host: 'a.test', origin: 'https://a.test', 'sec-fetch-site': 'same-origin' })).toBe(true);
    // a withheld origin ("null") passes only when the browser itself says same-origin
    expect(sameOrigin({ host: 'a.test', origin: 'null', 'sec-fetch-site': 'same-origin' })).toBe(true);
    expect(sameOrigin({ host: 'a.test', origin: 'null' })).toBe(false);
    expect(sameOrigin({ host: 'a.test', origin: 'null', 'sec-fetch-site': 'cross-site' })).toBe(false);
    expect((await login({ user: 'ops', pass: 's3cret-pass' }, { Origin: 'null', 'Sec-Fetch-Site': 'same-origin', 'X-Forwarded-For': '10.3.0.1' })).status).toBe(303);
    expect(controlRequestAllowed({ 'x-paper-control': '1', 'content-type': 'application/json', host: 'a.test', origin: 'null' })).toBe(true);
    expect(controlRequestAllowed({ 'x-paper-control': '1', 'content-type': 'application/json', host: 'a.test', origin: 'https://evil.test' })).toBe(false);
  });

  it('sign out clears the cookie and says so', async () => {
    const out = await fetch(`${base}/logout`, { method: 'POST', redirect: 'manual', headers: { Origin: base } });
    expect(out.status).toBe(303);
    expect(out.headers.get('location')).toBe('/login?out=1');
    expect(out.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(await (await fetch(`${base}/login?out=1`)).text()).toContain('Anda sudah keluar.');
  });

  it('forged, expired or other-password sessions are refused; a session in its last days is renewed', async () => {
    const now = Date.now();
    const good = createSession(auth, now);
    expect(sessionExpiry(`${SESSION_COOKIE}=${good}`, auth, now)).toBe(now + 7 * 86_400_000);
    expect(sessionExpiry(`${SESSION_COOKIE}=${good.slice(0, -2)}xx`, auth, now)).toBeNull();
    expect(sessionExpiry(`${SESSION_COOKIE}=${createSession(auth, now - 8 * 86_400_000)}`, auth, now)).toBeNull();
    expect(sessionExpiry(`${SESSION_COOKIE}=${good}`, { user: 'ops', passSha256: sha('changed') }, now)).toBeNull();
    expect(sessionExpiry(`other=1; ${SESSION_COOKIE}=${good}`, auth, now)).not.toBeNull();
    expect((await fetch(`${base}/`, { redirect: 'manual', headers: { Cookie: `${SESSION_COOKIE}=${good.slice(0, -2)}xx` } })).status).toBe(303);
    const old = createSession(auth, now - 5 * 86_400_000);
    const r = await fetch(`${base}/`, { headers: { Cookie: `${SESSION_COOKIE}=${old}` } });
    expect(r.status).toBe(200);
    expect(r.headers.get('set-cookie')).toContain('Max-Age=604800');
    const fresh = await fetch(`${base}/`, { headers: { Cookie: `${SESSION_COOKIE}=${good}` } });
    expect(fresh.headers.get('set-cookie')).toBeNull();
  });
});
