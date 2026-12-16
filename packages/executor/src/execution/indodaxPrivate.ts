import crypto from 'node:crypto';
import { dec } from '../portfolio/money.js';
import type { DecInput } from '../portfolio/money.js';

/**
 * Indodax private REST API, TAPI v2 (btcid/indodax-official-api-docs, INDODAX-TradeAPI-2-Private.md, read
 * 2026-12-16). The legacy /tapi endpoint is being decommissioned and does not accept v2 keys.
 *   base https://api.indodax.com, GET with the parameters in the query string,
 *   headers `X-APIKEY` + `Sign` = HMAC-SHA256(secret, query string) hex, `timestamp` (ms) + `recvWindow`.
 *   errors: HTTP 4xx with {code, msg}; -1022 bad signature, -1002 / -2014 key not found, -2015 access denied,
 *   -1021 timestamp outside recvWindow, -1003 rate limit, -2013 order not found.
 *
 * SHADOW PHASE: this client can only READ (balances, open orders, one order). Only GET on the three read paths
 * below is allowed; any other method or path is refused before a request is made, so no code path can place or
 * cancel an order. `tradeParams` only builds the order the live venue would send, for logging and review.
 */
export interface IndodaxCredentials {
  key: string;
  secret: string;
}

export class IndodaxApiError extends Error {
  override readonly name = 'IndodaxApiError';
  constructor(
    message: string,
    readonly code: string,
    readonly status: number | null,
  ) {
    super(message);
  }
}

export interface IndodaxAccountInfo {
  /** Exchange clock (ms) from the response's Date header (1 s resolution), 0 when absent. */
  serverTime: number;
  idr: { free: string; hold: string };
  /** Non-zero coin balances only, lowercase asset code. */
  assets: Map<string, { free: string; hold: string }>;
  /** The account's boolean `can*` flags exactly as the exchange reports them (e.g. canTrade). */
  flags: Record<string, boolean>;
}

export interface IndodaxOpenOrder {
  orderId: string;
  clientOrderId: string | null;
  pair: string;
  side: 'buy' | 'sell';
  price: string;
  orderType: string;
  submitTime: number;
  amount: string;
  remain: string;
  /** Asset the amounts are in (the base coin). */
  unit: string;
}

export interface IndodaxOrderStatus {
  orderId: string;
  clientOrderId: string | null;
  status: string;
  price: string;
  raw: Record<string, unknown>;
}

const READ_PATHS = new Set(['/api/v2/account', '/api/v2/openOrders', '/api/v2/order']);
/** Exchange error codes -> the stable codes the rest of the system uses. */
const CODES: Record<string, string> = {
  '-1022': 'bad_sign',
  '-1002': 'invalid_credentials',
  '-2014': 'invalid_credentials',
  '-2015': 'access_denied',
  '-1021': 'timestamp_out_of_window',
  '-1003': 'too_many_requests',
  '-2013': 'order_not_found',
};

export function signQuery(query: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(query).digest('hex');
}

/** Exchange-safe client order id: max 36 chars of [A-Za-z0-9_-]; longer or unsafe ids map to a stable hash. */
export function exchangeClientId(id: string): string {
  if (/^[A-Za-z0-9_-]{1,36}$/.test(id)) return id;
  return `h-${crypto.createHash('sha256').update(id).digest('hex').slice(0, 34)}`;
}

/** "btc_idr" -> "btcidr" (v2 symbols have no separator). */
export const v2Symbol = (pair: string): string => pair.toLowerCase().replace('_', '');
/** "btcidr" -> "btc_idr" for the quotes Indodax lists. */
export function pairFromV2(symbol: string): string {
  const s = symbol.toLowerCase();
  const q = ['idr', 'usdt'].find((x) => s.endsWith(x) && s.length > x.length);
  return q ? `${s.slice(0, -q.length)}_${q}` : s;
}

/** Body of `POST /api/v2/order` the live venue would send for a limit order (without timestamp or signature). */
export function tradeParams(o: { symbol: string; side: 'buy' | 'sell'; price: DecInput; quantity: DecInput; clientOrderId: string }): Record<string, string> {
  return {
    symbol: v2Symbol(o.symbol),
    side: o.side.toUpperCase(),
    type: 'LIMIT',
    price: dec(o.price).toFixed(),
    quantity: dec(o.quantity).toFixed(),
    timeInForce: 'GTC',
    newClientOrderId: exchangeClientId(o.clientOrderId),
  };
}

const num = (v: unknown): string => {
  if (v === null || v === undefined || v === '') return '0';
  try {
    return dec(String(v)).toFixed();
  } catch {
    return '0';
  }
};

export class IndodaxPrivateClient {
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly base: string;
  private readonly timeoutMs: number;
  private readonly recvWindow: number;

  constructor(
    private readonly creds: IndodaxCredentials,
    opts: { fetch?: typeof fetch; now?: () => number; base?: string; timeoutMs?: number; recvWindow?: number } = {},
  ) {
    if (!creds.key || !creds.secret) throw new Error('Indodax API key and secret are both required');
    this.fetchFn = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
    this.base = opts.base ?? 'https://api.indodax.com';
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.recvWindow = opts.recvWindow ?? 5_000;
  }

  private async call(method: string, path: string, params: Record<string, string> = {}): Promise<{ body: unknown; date: number }> {
    if (method !== 'GET' || !READ_PATHS.has(path)) throw new Error(`Indodax ${method} ${path} is not allowed in the shadow phase (read-only client)`);
    const query = new URLSearchParams({ ...params, timestamp: String(this.now()), recvWindow: String(this.recvWindow) }).toString();
    let res: Response;
    try {
      res = await this.fetchFn(`${this.base}${path}?${query}`, {
        method: 'GET',
        headers: { 'X-APIKEY': this.creds.key, Sign: signQuery(query, this.creds.secret), Accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new IndodaxApiError(`network: ${(e as Error).message}`, 'network', null);
    }
    const text = await res.text();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      // Cloudflare / proxy pages are HTML. Reported as is; never worked around.
      throw new IndodaxApiError(`HTTP ${res.status}: non-JSON response${res.status === 403 ? ' (blocked by the exchange or its firewall)' : ''}`, `http_${res.status}`, res.status);
    }
    const err = body && typeof body === 'object' && !Array.isArray(body) ? (body as { code?: unknown; msg?: unknown; error?: unknown }) : null;
    if (res.status !== 200 || (err && err.code !== undefined && Number(err.code) < 0)) {
      const raw = err?.code !== undefined ? String(err.code) : '';
      throw new IndodaxApiError(String(err?.msg ?? err?.error ?? `HTTP ${res.status}`).slice(0, 300), CODES[raw] ?? (raw ? `code_${raw}` : `http_${res.status}`), res.status);
    }
    const date = Date.parse(res.headers.get('date') ?? '');
    // The Date header is truncated to the second: +500 ms centres it.
    return { body, date: Number.isFinite(date) ? date + 500 : 0 };
  }

  async getInfo(): Promise<IndodaxAccountInfo> {
    const { body, date } = await this.call('GET', '/api/v2/account');
    const r = (body ?? {}) as Record<string, unknown>;
    const assets = new Map<string, { free: string; hold: string }>();
    let idr = { free: '0', hold: '0' };
    for (const b of Array.isArray(r.balances) ? (r.balances as Record<string, unknown>[]) : []) {
      const asset = String(b.asset ?? '').toLowerCase();
      if (!asset) continue;
      const v = { free: num(b.free), hold: num(b.locked) };
      if (asset === 'idr') idr = v;
      else if (!dec(v.free).isZero() || !dec(v.hold).isZero()) assets.set(asset, v);
    }
    // Only the boolean can* flags are kept; the account id and anything else in the reply are dropped.
    const flags = Object.fromEntries(Object.entries(r).filter(([k, v]) => /^can[A-Z]/.test(k) && typeof v === 'boolean')) as Record<string, boolean>;
    return { serverTime: date, idr, assets: new Map([...assets].sort((a, b) => a[0].localeCompare(b[0]))), flags };
  }

  async openOrders(): Promise<IndodaxOpenOrder[]> {
    const { body } = await this.call('GET', '/api/v2/openOrders');
    return (Array.isArray(body) ? (body as Record<string, unknown>[]) : []).map((o) => {
      const pair = pairFromV2(String(o.symbol ?? ''));
      const amount = dec(num(o.origQty));
      return {
        orderId: String(o.orderId),
        clientOrderId: o.clientOrderId ? String(o.clientOrderId) : null,
        pair,
        side: String(o.side).toLowerCase() === 'sell' ? 'sell' : 'buy',
        price: num(o.price),
        orderType: String(o.type ?? 'LIMIT').toLowerCase(),
        submitTime: Number(o.time ?? 0),
        amount: amount.toFixed(),
        remain: amount.sub(num(o.executedQty)).toFixed(),
        unit: pair.split('_')[0]!,
      };
    });
  }

  /** null when the exchange does not know the id. */
  async orderByClientId(pair: string, clientOrderId: string): Promise<IndodaxOrderStatus | null> {
    try {
      const { body } = await this.call('GET', '/api/v2/order', { symbol: v2Symbol(pair), origClientOrderId: exchangeClientId(clientOrderId) });
      const o = (body ?? {}) as Record<string, unknown>;
      return { orderId: String(o.orderId), clientOrderId: o.clientOrderId ? String(o.clientOrderId) : null, status: String(o.status ?? 'unknown'), price: num(o.price), raw: o };
    } catch (e) {
      if (e instanceof IndodaxApiError && e.code === 'order_not_found') return null;
      throw e;
    }
  }
}
