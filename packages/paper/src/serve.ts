import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { CONTROL_ACTIONS, applyAction, readAck, readControl, writeControl, type ControlAction } from './control.js';
import { fillsCsv, readEvents, readJson } from './panels.js';
import { LIVE_FILE, type LiveSnapshot } from './live.js';
import type { HealthSnapshot, MarketSnapshot } from './panels.js';
import type { MakerReport } from './maker/run.js';
import { LANES, renderBody, renderDashboard, type Lane, type LiveInfo } from './dashboard.js';
import { loadState } from './state.js';
import { shell } from './ui.js';
import { renderLoginPage, safeNext } from './login.js';
import { renderChartsPage, type VoteCharts } from './charts.js';
import { REALITY_FILE, renderReality, type RealityFile } from './reality.js';
import { TRENDING_FILE, type TrendingFile } from './trending.js';
import { renderSystemBody, renderSystemPage } from './system.js';

/** Constant-time comparison of two strings of any length. */
export function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export interface Auth {
  user: string;
  /** hex sha256 of the password; the password itself never lives in config or logs. */
  passSha256: string;
}

/** User and password against `auth`, in constant time. */
export function checkPassword(user: string, pass: string, auth: Auth): boolean {
  const okUser = safeEqual(user, auth.user);
  const okPass = safeEqual(crypto.createHash('sha256').update(pass).digest('hex'), auth.passSha256.toLowerCase());
  return okUser && okPass && pass.length > 0;
}

/** Validates an HTTP Basic header against `auth` (scripts and curl). Fails closed on any malformed input. */
export function checkBasic(header: string | undefined, auth: Auth): boolean {
  if (!header?.startsWith('Basic ')) return false;
  const raw = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const i = raw.indexOf(':');
  if (i < 0) return false;
  return checkPassword(raw.slice(0, i), raw.slice(i + 1), auth);
}

/**
 * Browser sessions: `__Host-session=<expiry ms>.<HMAC>` (HttpOnly, Secure, SameSite=Strict, path /). The HMAC key
 * is derived from the password hash, so changing the password signs everyone out; nothing is stored server-side.
 */
export const SESSION_COOKIE = '__Host-session';
export const SESSION_TTL_MS = 7 * 86_400_000;
const sessionKey = (auth: Auth): Buffer => crypto.createHmac('sha256', auth.passSha256.toLowerCase()).update('paper-dashboard-session-v1').digest();
const sessionSig = (auth: Auth, exp: number): string => crypto.createHmac('sha256', sessionKey(auth)).update(`${auth.user}|${exp}`).digest('base64url');

export function createSession(auth: Auth, now: number, ttl = SESSION_TTL_MS): string {
  const exp = now + ttl;
  return `${exp}.${sessionSig(auth, exp)}`;
}

export function sessionCookie(value: string, maxAgeSec: number): string {
  return `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=Strict`;
}

/** Expiry (ms) of a valid session cookie in the Cookie header, null otherwise. */
export function sessionExpiry(cookieHeader: string | undefined, auth: Auth, now: number): number | null {
  let value: string | null = null;
  for (const part of (cookieHeader ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === SESSION_COOKIE) value = part.slice(i + 1).trim();
  }
  const m = value ? /^(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(value) : null;
  if (!m) return null;
  const exp = Number(m[1]);
  if (!(exp > now) || exp > now + SESSION_TTL_MS + 60_000) return null;
  return safeEqual(m[2]!, sessionSig(auth, exp)) ? exp : null;
}

/** Form posts (sign in / sign out) must come from this site: Origin and Fetch-Metadata, when sent, must agree. */
export function sameOrigin(h: http.IncomingHttpHeaders): boolean {
  const site = h['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = h.origin;
  // "null" is what a browser sends when it withholds the origin (privacy settings, sandboxed frames): it proves
  // nothing either way, so then only the browser's own Fetch-Metadata may vouch for the request.
  if (origin === 'null') return site === 'same-origin';
  if (origin) {
    try {
      if (new URL(origin).host !== h.host) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export interface ServeOptions {
  /** Read-only data dir (paper-state.json, heartbeat.json). */
  dataDir: string;
  /** Control dir (control.json written here, ack.json read). */
  ctlDir: string;
  port: number;
  auth: Auth;
}

/**
 * CSRF guard for state-changing requests. Basic auth is sent by the browser automatically, so a cross-site form
 * could otherwise trigger actions: require a custom header (not sendable cross-site without CORS) and, when the
 * browser sends an Origin, that it matches the Host.
 */
export function controlRequestAllowed(h: http.IncomingHttpHeaders): boolean {
  if (h['x-paper-control'] !== '1') return false;
  if (!String(h['content-type'] ?? '').toLowerCase().startsWith('application/json')) return false;
  const origin = h.origin;
  // The custom header is the CSRF proof here; a withheld ("null") origin is not a mismatch.
  if (origin && origin !== 'null') {
    try {
      if (new URL(origin).host !== h.host) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function readBody(req: http.IncomingMessage, max = 512): Promise<string | null> {
  return new Promise((resolve) => {
    let body = '';
    let over = false;
    req.on('data', (c: Buffer) => {
      body += c.toString('utf8');
      if (body.length > max) {
        over = true;
        req.destroy();
      }
    });
    req.on('end', () => resolve(over ? null : body));
    req.on('error', () => resolve(null));
  });
}

function live(o: ServeOptions, nonce: string): LiveInfo {
  let disk: LiveInfo['disk'] = null;
  try {
    const s = fs.statfsSync(o.dataDir);
    disk = { totalBytes: Number(s.blocks) * Number(s.bsize), freeBytes: Number(s.bavail) * Number(s.bsize) };
  } catch {
    /* statfs unavailable: panel shows n/a */
  }
  let heartbeat: LiveInfo['heartbeat'] = null;
  try {
    heartbeat = JSON.parse(fs.readFileSync(`${o.dataDir}/heartbeat.json`, 'utf8')) as LiveInfo['heartbeat'];
  } catch {
    /* daemon has not written one yet */
  }
  const extras = {
    market: readJson<MarketSnapshot>(`${o.dataDir}/market.json`),
    health: readJson<HealthSnapshot>(`${o.dataDir}/health.json`),
    maker: readJson<MakerReport>(`${o.dataDir}/maker-report.json`),
    events: readEvents(o.dataDir, 40),
    account: readJson<LiveSnapshot>(`${o.dataDir}/${LIVE_FILE}`),
  };
  return { control: readControl(o.ctlDir), ack: readAck(o.ctlDir), heartbeat, disk, nonce, extras };
}

const LOCK_AFTER = 5;
const LOCK_MS = 10 * 60_000;
const FAIL_WINDOW_MS = 15 * 60_000;

/**
 * Live monitoring and control page for the PAPER account. Browsers sign in on /login (session cookie); scripts may
 * send HTTP Basic. The browser's own login box is never triggered. Refuses to start without credentials.
 * Terminate TLS in front (reverse proxy): the session cookie is Secure.
 */
export function startServer(o: ServeOptions): http.Server {
  if (!o.auth.user || !/^[0-9a-f]{64}$/i.test(o.auth.passSha256)) throw new Error('refusing to serve without DASH_USER and a 64-hex DASH_PASS_SHA256');
  const fails = new Map<string, { n: number; last: number; until: number }>();
  const lockedUntil = (ip: string, now: number): number => {
    const f = fails.get(ip);
    return f && f.until > now ? f.until : 0;
  };
  const failed = (ip: string, now: number): void => {
    const prev = fails.get(ip);
    // A lock that ran out starts a fresh count; otherwise failures within the window add up.
    const n = prev && prev.until > 0 && prev.until <= now ? 1 : prev && now - prev.last < FAIL_WINDOW_MS ? prev.n + 1 : 1;
    fails.set(ip, { n, last: now, until: n >= LOCK_AFTER ? now + LOCK_MS : 0 });
    if (fails.size > 5000) for (const [k, v] of fails) if (now - v.last > FAIL_WINDOW_MS && v.until <= now) fails.delete(k);
  };
  let lastControlAt = 0;
  // same-origin, not no-referrer: with no-referrer browsers send `Origin: null` on this site's own form posts.
  const BASE = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' };
  const loginCsp = `default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
  const srv = http.createServer(async (req, res) => {
    let base: Record<string, string> = BASE;
    // Behind the reverse proxy every request arrives from the proxy's address, so use the forwarded client address.
    const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',')[0]?.trim();
    const ip = fwd || String(req.socket.remoteAddress ?? '');
    const now = Date.now();
    const [url, query = ''] = (req.url ?? '/').split('?') as [string, string?];
    const qs = new URLSearchParams(query);
    // Pages: / (V2), /vote, /vote4h, /charts, /system. The fragment of a live page is /fragment?page=<id>.
    const page = url === '/vote' ? 'vote' : url === '/vote4h' ? 'vote4h' : url === '/dip' ? 'dip' : url === '/system' ? 'system' : url === '/fragment' ? (qs.get('page') ?? qs.get('lane') ?? 'v2') : 'v2';
    const lane: Lane = page === 'dip' || qs.get('lane') === 'dip' ? 'dip' : page === 'vote4h' || qs.get('lane') === 'vote4h' ? 'vote4h' : page === 'vote' || qs.get('lane') === 'vote' ? 'vote' : 'v2';
    if (url === '/healthz') {
      res.writeHead(200, base).end('ok');
      return;
    }
    const session = sessionExpiry(req.headers.cookie, o.auth, now);
    const loginPage = (status: number, p: Parameters<typeof renderLoginPage>[0], extra: Record<string, string> = {}): void => {
      res.writeHead(status, { ...BASE, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': loginCsp, ...extra }).end(renderLoginPage(p));
    };
    const lockText = (until: number): string => `Terlalu banyak percobaan gagal. Coba lagi dalam ${Math.max(1, Math.ceil((until - now) / 60_000))} menit.`;

    // ---- sign in / sign out (no session needed)
    if (url === '/login' && req.method === 'GET') {
      const next = safeNext(qs.get('next'));
      if (session) {
        res.writeHead(303, { ...BASE, Location: next }).end();
        return;
      }
      loginPage(200, qs.get('out') === '1' ? { next, info: 'Anda sudah keluar.' } : { next });
      return;
    }
    if (url === '/login' && req.method === 'POST') {
      if (!sameOrigin(req.headers)) {
        res.writeHead(403, BASE).end('Forbidden');
        return;
      }
      const form = new URLSearchParams((await readBody(req, 2048)) ?? '');
      const next = safeNext(form.get('next'));
      const user = (form.get('user') ?? '').slice(0, 100);
      const held = lockedUntil(ip, now);
      if (held) {
        loginPage(429, { next, user, error: lockText(held) }, { 'Retry-After': String(Math.ceil((held - now) / 1000)) });
        return;
      }
      if (!checkPassword(user, form.get('pass') ?? '', o.auth)) {
        failed(ip, now);
        const l = lockedUntil(ip, now);
        loginPage(l ? 429 : 401, { next, user, error: l ? lockText(l) : 'Nama pengguna atau kata sandi salah.' });
        return;
      }
      fails.delete(ip);
      console.log(JSON.stringify({ t: new Date(now).toISOString(), event: 'login', ip }));
      res.writeHead(303, { ...BASE, Location: next, 'Set-Cookie': sessionCookie(createSession(o.auth, now), SESSION_TTL_MS / 1000) }).end();
      return;
    }
    if (url === '/logout') {
      if (req.method !== 'POST') {
        res.writeHead(405, { ...BASE, Allow: 'POST' }).end('Method not allowed');
        return;
      }
      if (!sameOrigin(req.headers)) {
        res.writeHead(403, BASE).end('Forbidden');
        return;
      }
      res.writeHead(303, { ...BASE, Location: '/login?out=1', 'Set-Cookie': sessionCookie('', 0) }).end();
      return;
    }

    // ---- everything else needs a session (browsers) or HTTP Basic (scripts)
    let authed = session !== null;
    if (!authed && req.headers.authorization) {
      if (lockedUntil(ip, now)) {
        res.writeHead(429, { ...BASE, 'Retry-After': '60' }).end('Too many attempts');
        return;
      }
      authed = checkBasic(req.headers.authorization, o.auth);
      if (authed) fails.delete(ip);
      else failed(ip, now);
    }
    if (!authed) {
      // Pages go to the sign-in page; data requests get a plain 401 (no WWW-Authenticate: no browser login box).
      const data = url === '/fragment' || url.startsWith('/api/') || url.startsWith('/export/');
      if (req.method === 'GET' && !data) res.writeHead(303, { ...BASE, Location: `/login?next=${encodeURIComponent(safeNext(req.url))}` }).end();
      else res.writeHead(401, { ...BASE, 'Content-Type': 'application/json' }).end('{"error":"login required"}');
      return;
    }
    // Sliding renewal: a session in its last 3 days is extended by any signed-in request.
    if (session && session - now < 3 * 86_400_000) base = { ...BASE, 'Set-Cookie': sessionCookie(createSession(o.auth, now), SESSION_TTL_MS / 1000) };
    const st = loadState(`${o.dataDir}/${LANES[lane].file}`);

    if (req.method === 'POST' && url === '/api/control') {
      const json = { ...base, 'Content-Type': 'application/json' };
      if (!controlRequestAllowed(req.headers)) {
        res.writeHead(403, json).end('{"error":"forbidden"}');
        return;
      }
      if (now - lastControlAt < 2000) {
        res.writeHead(429, json).end('{"error":"too fast"}');
        return;
      }
      const raw = await readBody(req);
      let action: unknown;
      try {
        action = (JSON.parse(raw ?? '') as { action?: unknown }).action;
      } catch {
        action = undefined;
      }
      if (typeof action !== 'string' || !(CONTROL_ACTIONS as readonly string[]).includes(action)) {
        res.writeHead(400, json).end('{"error":"unknown action"}');
        return;
      }
      lastControlAt = now;
      const next = applyAction(readControl(o.ctlDir), action as ControlAction, now, o.auth.user, crypto.randomUUID());
      writeControl(o.ctlDir, next);
      console.log(JSON.stringify({ t: new Date(now).toISOString(), event: 'control', action, by: o.auth.user }));
      res.writeHead(200, json).end(JSON.stringify({ ok: true, paused: next.paused }));
      return;
    }

    if (req.method === 'GET' && url === '/export/fills.csv') {
      if (!st) {
        res.writeHead(503, base).end('no state');
        return;
      }
      res.writeHead(200, { ...base, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${lane === 'vote' ? 'vote' : lane === 'vote4h' ? 'vote4h' : lane === 'dip' ? 'dip' : 'paper'}-fills.csv"` }).end(fillsCsv(st));
      return;
    }
    if (req.method === 'GET' && url === '/charts') {
      // Candles + signals of the momentum-vote lane, data written by the daemon. One small nonce'd script adds the crosshair,
      // tooltip and filter; it has no network access (connect-src not granted) and the page reads fine without it.
      const nonce = crypto.randomBytes(16).toString('base64');
      const csp = `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
      const page = renderChartsPage(readJson<VoteCharts>(`${o.dataDir}/vote-charts.json`), loadState(`${o.dataDir}/${LANES.vote.file}`), now, readJson<TrendingFile>(`${o.dataDir}/${TRENDING_FILE}`), nonce);
      res.writeHead(200, { ...base, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp }).end(page);
      return;
    }
    if (req.method === 'GET' && url === '/reality') {
      // Static page (no script): real order-book cost vs the cost the paper account assumes.
      const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
      res.writeHead(200, { ...base, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp }).end(renderReality(readJson<RealityFile>(`${o.dataDir}/${REALITY_FILE}`), now));
      return;
    }
    if (req.method === 'GET' && url === '/' && qs.get('lane') === 'vote') {
      // Old bookmark of the vote lane.
      res.writeHead(302, { ...base, Location: '/vote' }).end();
      return;
    }
    if (req.method !== 'GET' || (url !== '/' && url !== '/vote' && url !== '/vote4h' && url !== '/dip' && url !== '/system' && url !== '/fragment')) {
      res.writeHead(404, base).end('Not found');
      return;
    }
    const nonce = crypto.randomBytes(16).toString('base64');
    const csp = `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
    const html = { ...base, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp };
    const empty = '<section class="hero"><p class="state">Belum ada data akun</p><p class="why">File akun simulasi belum dibuat. Program paper membuatnya saat pertama kali berjalan.</p></section>';
    if (page === 'system') {
      const v2 = loadState(`${o.dataDir}/${LANES.v2.file}`);
      const vote = loadState(`${o.dataDir}/${LANES.vote.file}`);
      res.writeHead(200, html).end(url === '/fragment' ? renderSystemBody(now, live(o, nonce), v2, vote) : renderSystemPage(now, live(o, nonce), v2, vote));
      return;
    }
    if (url === '/fragment') {
      res.writeHead(200, html).end(st ? renderBody(st, now, live(o, nonce), lane) : empty);
      return;
    }
    res.writeHead(200, html).end(st ? renderDashboard(st, now, live(o, nonce), lane) : shell({ title: LANES[lane].name, page: lane, body: empty }));
  });
  srv.listen(o.port);
  return srv;
}
