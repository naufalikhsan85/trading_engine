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
import { renderChartsPage, type VoteCharts } from './charts.js';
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
  if (origin) {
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

/**
 * Live monitoring and control page for the PAPER account, behind HTTP Basic auth. Refuses to start without
 * credentials. Terminate TLS in front (reverse proxy) before exposing it beyond a trusted network.
 */
export function startServer(o: ServeOptions): http.Server {
  if (!o.auth.user || !/^[0-9a-f]{64}$/i.test(o.auth.passSha256)) throw new Error('refusing to serve without DASH_USER and a 64-hex DASH_PASS_SHA256');
  const fails = new Map<string, { n: number; until: number }>();
  let lastControlAt = 0;
  const base = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' };
  const srv = http.createServer(async (req, res) => {
    // Behind the reverse proxy every request arrives from the proxy's address, so use the forwarded client address.
    const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',')[0]?.trim();
    const ip = fwd || String(req.socket.remoteAddress ?? '');
    const f = fails.get(ip);
    if (f && f.until > Date.now()) {
      res.writeHead(429, { ...base, 'Retry-After': '60' }).end('Too many attempts');
      return;
    }
    const [url, query = ''] = (req.url ?? '/').split('?') as [string, string?];
    const qs = new URLSearchParams(query);
    // Pages: / (V2), /vote, /charts, /system. The fragment of a live page is /fragment?page=<id>.
    const page = url === '/vote' ? 'vote' : url === '/system' ? 'system' : url === '/fragment' ? (qs.get('page') ?? qs.get('lane') ?? 'v2') : 'v2';
    const lane: Lane = page === 'vote' || qs.get('lane') === 'vote' ? 'vote' : 'v2';
    if (url === '/healthz') {
      res.writeHead(200, base).end('ok');
      return;
    }
    if (!checkBasic(req.headers.authorization, o.auth)) {
      // Only a request that actually carried credentials counts as a failed attempt: browsers first ask without
      // any (that 401 is the normal challenge), and must not burn the allowance.
      if (req.headers.authorization) {
        const prev = f && f.until <= Date.now() && f.until > 0 ? { n: 0, until: 0 } : f;
        const n = (prev?.n ?? 0) + 1;
        fails.set(ip, { n, until: n >= 5 ? Date.now() + 60_000 : 0 });
      }
      res.writeHead(401, { ...base, 'WWW-Authenticate': 'Basic realm="paper monitor", charset="UTF-8"' }).end('Authentication required');
      return;
    }
    fails.delete(ip);
    const now = Date.now();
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
      res.writeHead(200, { ...base, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${lane === 'vote' ? 'vote' : 'paper'}-fills.csv"` }).end(fillsCsv(st));
      return;
    }
    if (req.method === 'GET' && url === '/charts') {
      // Static page (no script): candles + signals of the momentum-vote lane, data written by the daemon.
      const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
      const page = renderChartsPage(readJson<VoteCharts>(`${o.dataDir}/vote-charts.json`), loadState(`${o.dataDir}/${LANES.vote.file}`), now);
      res.writeHead(200, { ...base, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp }).end(page);
      return;
    }
    if (req.method === 'GET' && url === '/' && qs.get('lane') === 'vote') {
      // Old bookmark of the vote lane.
      res.writeHead(302, { ...base, Location: '/vote' }).end();
      return;
    }
    if (req.method !== 'GET' || (url !== '/' && url !== '/vote' && url !== '/system' && url !== '/fragment')) {
      res.writeHead(404, base).end('Not found');
      return;
    }
    const nonce = crypto.randomBytes(16).toString('base64');
    const csp = `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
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
