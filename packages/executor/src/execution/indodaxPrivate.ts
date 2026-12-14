import crypto from 'node:crypto';
import { dec } from '../portfolio/money.js';
import type { DecInput } from '../portfolio/money.js';

/**
 * Indodax private REST API (https://indodax.com/tapi), per the official docs (btcid/indodax-official-api-docs,
 * Private-RestAPI.md, read 2026-12-14): POST, form body, headers `Key` + `Sign` = HMAC-SHA512(secret, body) hex,
 * `method` + `timestamp` (ms) in the body. Responses: {success: 1, return: ...} or {success: 0, error, error_code}.
 *
 * SHADOW PHASE: this client can only READ (balances, open orders, one order). `trade`, `cancel*` and every other method outside
 * the read-only allowlist are refused before anything is sent, so no code path can place an order. `tradeParams` only builds the request
 * the live venue would send, for logging and review.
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
  /** Exchange clock (ms), for drift checks. */
  serverTime: number;
  idr: { free: string; hold: string };
  /** Non-zero coin balances only, lowercase asset code. */
  assets: Map<string, { free: string; hold: string }>;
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
  /** 'idr' when the order was sized in IDR, otherwise the base asset. */
  unit: string;
}

export interface IndodaxOrderStatus {
  orderId: string;
  clientOrderId: string | null;
  status: string;
  price: string;
  raw: Record<string, unknown>;
}

const READ_ONLY = new Set(['getInfo', 'openOrders', 'getOrder', 'getOrderByClientOrderId', 'transHistory']);

export function signBody(body: string, secret: string): string {
  return crypto.createHmac('sha512', secret).update(body).digest('hex');
}

/** Exchange-safe client order id: max 36 chars of [A-Za-z0-9_-]; longer or unsafe ids map to a stable hash. */
export function exchangeClientId(id: string): string {
  if (/^[A-Za-z0-9_-]{1,36}$/.test(id)) return id;
  return `h-${crypto.createHash('sha256').update(id).digest('hex').slice(0, 34)}`;
}

/** The `trade` request body (without method/timestamp/signature) the live venue would send for a limit order. */
export function tradeParams(o: { symbol: string; side: 'buy' | 'sell'; price: DecInput; quantity: DecInput; clientOrderId: string }): Record<string, string> {
  const base = o.symbol.toLowerCase().split('_')[0]!;
  return {
    pair: o.symbol.toLowerCase(),
    type: o.side,
    price: dec(o.price).toFixed(),
    // Sized in coin for both sides: the docs advise against IDR-sized limit buys (they can under-fill).
    [base]: dec(o.quantity).toFixed(),
    order_type: 'limit',
    time_in_force: 'GTC',
    client_order_id: exchangeClientId(o.clientOrderId),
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
  private readonly url: string;
  private readonly timeoutMs: number;

  constructor(
    private readonly creds: IndodaxCredentials,
    opts: { fetch?: typeof fetch; now?: () => number; url?: string; timeoutMs?: number } = {},
  ) {
    if (!creds.key || !creds.secret) throw new Error('Indodax API key and secret are both required');
    this.fetchFn = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
    this.url = opts.url ?? 'https://indodax.com/tapi';
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  private async call(method: string, params: Record<string, string> = {}): Promise<Record<string, unknown>> {
    if (!READ_ONLY.has(method)) throw new Error(`Indodax method "${method}" is not allowed in the shadow phase (read-only client)`);
    const body = new URLSearchParams({ method, timestamp: String(this.now()), ...params }).toString();
    let res: Response;
    try {
      res = await this.fetchFn(this.url, {
        method: 'POST',
        headers: { Key: this.creds.key, Sign: signBody(body, this.creds.secret), 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new IndodaxApiError(`network: ${(e as Error).message}`, 'network', null);
    }
    const text = await res.text();
    type Reply = { success?: number; error?: string; error_code?: string; return?: Record<string, unknown> };
    let j: Reply | null;
    try {
      j = JSON.parse(text) as Reply | null;
    } catch {
      // Cloudflare / proxy pages are HTML. Reported as is; never worked around.
      throw new IndodaxApiError(`HTTP ${res.status}: non-JSON response${res.status === 403 ? ' (blocked by the exchange or its firewall)' : ''}`, `http_${res.status}`, res.status);
    }
    if (!j || j.success !== 1 || j.error) {
      throw new IndodaxApiError(String(j?.error ?? `HTTP ${res.status}`).slice(0, 300), j?.error_code || `http_${res.status}`, res.status);
    }
    return j.return ?? {};
  }

  async getInfo(): Promise<IndodaxAccountInfo> {
    const r = await this.call('getInfo');
    const bal = (r.balance ?? {}) as Record<string, unknown>;
    const hold = (r.balance_hold ?? {}) as Record<string, unknown>;
    const assets = new Map<string, { free: string; hold: string }>();
    for (const k of Object.keys({ ...bal, ...hold }).sort()) {
      if (k === 'idr' || k.startsWith('frozen_')) continue;
      const free = num(bal[k]);
      const h = num(hold[k]);
      if (!dec(free).isZero() || !dec(h).isZero()) assets.set(k.toLowerCase(), { free, hold: h });
    }
    return { serverTime: Number(r.server_time ?? 0) * 1000, idr: { free: num(bal.idr), hold: num(hold.idr) }, assets };
  }

  async openOrders(): Promise<IndodaxOpenOrder[]> {
    const r = await this.call('openOrders');
    const raw = r.orders ?? {};
    const byPair: Record<string, Record<string, unknown>[]> = Array.isArray(raw) ? { '': raw as Record<string, unknown>[] } : (raw as Record<string, Record<string, unknown>[]>);
    const out: IndodaxOpenOrder[] = [];
    for (const [pair, list] of Object.entries(byPair)) {
      for (const o of list ?? []) {
        const unitKey = Object.keys(o).find((k) => k.startsWith('order_') && k !== 'order_id' && k !== 'order_type');
        const unit = unitKey ? unitKey.slice('order_'.length) : '';
        out.push({
          orderId: String(o.order_id),
          clientOrderId: o.client_order_id ? String(o.client_order_id) : null,
          pair: String(o.pair ?? pair),
          side: o.type === 'sell' ? 'sell' : 'buy',
          price: num(o.price),
          orderType: String(o.order_type ?? 'limit'),
          submitTime: Number(o.submit_time ?? 0) * 1000,
          amount: num(unitKey ? o[unitKey] : 0),
          remain: num(o[`remain_${unit}`]),
          unit,
        });
      }
    }
    return out;
  }

  /** null when the exchange does not know the id. */
  async orderByClientId(clientOrderId: string): Promise<IndodaxOrderStatus | null> {
    try {
      const r = await this.call('getOrderByClientOrderId', { client_order_id: exchangeClientId(clientOrderId) });
      const o = (r.order ?? {}) as Record<string, unknown>;
      return { orderId: String(o.order_id), clientOrderId: o.client_order_id ? String(o.client_order_id) : null, status: String(o.status ?? 'unknown'), price: num(o.price), raw: o };
    } catch (e) {
      if (e instanceof IndodaxApiError && /not.?found|tidak ditemukan|invalid order/i.test(`${e.code} ${e.message}`)) return null;
      throw e;
    }
  }
}
