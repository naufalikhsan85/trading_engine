import crypto from 'node:crypto';
import http from 'node:http';
import { renderDashboard } from './dashboard.js';
import { loadState } from './state.js';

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

/** Validates an HTTP Basic header against `auth`. Fails closed on any malformed input. */
export function checkBasic(header: string | undefined, auth: Auth): boolean {
  if (!header?.startsWith('Basic ')) return false;
  const raw = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const i = raw.indexOf(':');
  if (i < 0) return false;
  const user = raw.slice(0, i);
  const pass = raw.slice(i + 1);
  const okUser = safeEqual(user, auth.user);
  const okPass = safeEqual(crypto.createHash('sha256').update(pass).digest('hex'), auth.passSha256.toLowerCase());
  return okUser && okPass;
}

export interface ServeOptions {
  stateFile: string;
  port: number;
  auth: Auth;
}

/**
 * Read-only live dashboard: renders the CURRENT paper state on each request (30 s cache). Always behind HTTP
 * Basic auth; refuses to start without credentials. Terminate TLS in front (reverse proxy) before exposing it.
 */
export function startServer(o: ServeOptions): http.Server {
  if (!o.auth.user || !/^[0-9a-f]{64}$/i.test(o.auth.passSha256)) throw new Error('refusing to serve without DASH_USER and a 64-hex DASH_PASS_SHA256');
  let cache: { at: number; html: string } | null = null;
  const fails = new Map<string, { n: number; until: number }>();
  const srv = http.createServer((req, res) => {
    const ip = String(req.socket.remoteAddress ?? '');
    const f = fails.get(ip);
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data:; base-uri 'none'; form-action 'none'" };
    if (f && f.until > Date.now()) {
      res.writeHead(429, { ...headers, 'Retry-After': '60' }).end('Too many attempts');
      return;
    }
    if (req.url === '/healthz') {
      res.writeHead(200, headers).end('ok');
      return;
    }
    if (!checkBasic(req.headers.authorization, o.auth)) {
      const n = (f?.n ?? 0) + 1;
      fails.set(ip, { n, until: n >= 5 ? Date.now() + 60_000 : 0 });
      res.writeHead(401, { ...headers, 'WWW-Authenticate': 'Basic realm="paper monitor", charset="UTF-8"' }).end('Authentication required');
      return;
    }
    fails.delete(ip);
    if (req.method !== 'GET' || (req.url !== '/' && !req.url?.startsWith('/?'))) {
      res.writeHead(404, headers).end('Not found');
      return;
    }
    const now = Date.now();
    if (!cache || now - cache.at > 30_000) {
      const st = loadState(o.stateFile);
      cache = { at: now, html: st ? renderDashboard(st, now) : '<!DOCTYPE html><title>No data</title><p>No paper state yet.</p>' };
    }
    res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' }).end(cache.html);
  });
  srv.listen(o.port);
  return srv;
}
