import fs from 'node:fs';
import pg from 'pg';
import { D, dec, floorToStep, IndodaxApiError, tradeParams } from '@algo/executor';
import type { IndodaxCredentials, IndodaxOpenOrder, IndodaxPrivateClient } from '@algo/executor';
import type { TickReport } from './state.js';

/**
 * LIVE SHADOW MODE: the real Indodax account is READ (balances, open orders) and every order the paper lanes
 * submit is translated into the order the live venue WOULD send for the real account (same fraction of equity,
 * real exchange rules, real free balance). Nothing is sent: the private client refuses trade/cancel methods.
 */
export const LIVE_FILE = 'live-account.json';
export const SHADOW_LOG = 'live-shadow.jsonl';
const KEEP_SHADOW = 30;

export type Lane = 'v2' | 'vote';

export interface ShadowOrder {
  at: number;
  lane: Lane;
  symbol: string;
  side: 'buy' | 'sell';
  reason: string;
  paperQty: string;
  limitPrice: string;
  paperEquityIdr: string;
  realEquityIdr: string | null;
  realQty: string;
  realNotionalIdr: string;
  verdict: 'would_send' | 'below_minimum' | 'insufficient_idr' | 'insufficient_coin' | 'no_account_data' | 'no_market_rules';
  /** The exact `trade` body (without method, timestamp, key or signature) when the order would be sent. */
  request: Record<string, string> | null;
}

export interface LiveSnapshot {
  version: 1;
  mode: 'shadow';
  at: number;
  ok: boolean;
  error: { code: string; message: string } | null;
  /** Last successful read; balances below are from then when `ok` is false. */
  lastOkAt: number | null;
  /** Local clock minus exchange clock (ms), from the last successful read. */
  clockDriftMs: number | null;
  idr: { free: string; hold: string } | null;
  assets: { asset: string; free: string; hold: string; priceIdr: string | null; valueIdr: string | null }[];
  /** IDR (free + on hold) plus every priced coin; coins without an IDR price are listed in `unpriced`. */
  equityIdr: string | null;
  unpriced: string[];
  openOrders: IndodaxOpenOrder[];
  /** The account's `can*` permission flags as the exchange reports them (e.g. canTrade), from the last good read. */
  keyFlags: Record<string, boolean> | null;
  /** Newest first. */
  shadow: ShadowOrder[];
  lanes: Lane[];
  /** The daemon stopped reading after a rejected key (until the service restarts with a fixed key). */
  stopped?: boolean;
  /** Next read after a block or rate limit (ms), null when reads run on the normal 5-minute cadence. */
  retryAt?: number | null;
}

/**
 * How long to hold off after a failed read. A rejected key is not retried at all (Infinity: until the service
 * restarts with a fixed key), because repeated failed logins from the server's IP could get it blocked, and the
 * market-data collector shares that IP. A block (403) or rate limit waits an hour. Other errors: next round.
 */
export function liveHoldMs(s: LiveSnapshot): number {
  if (s.ok || !s.error) return 0;
  const { code, message } = s.error;
  if (code === 'invalid_credentials' || code === 'bad_sign' || code === 'access_denied' || /invalid credentials|bad sign/i.test(message)) return Infinity;
  if (code === 'http_403' || code === 'http_429' || code === 'too_many_requests') return 60 * 60_000;
  return 0;
}

export function liveCredsFromEnv(env: NodeJS.ProcessEnv): IndodaxCredentials | null {
  const key = (env.INDODAX_API_KEY ?? '').trim();
  const secret = (env.INDODAX_API_SECRET ?? '').trim();
  return key && secret ? { key, secret } : null;
}

export function shadowLanesFromEnv(env: NodeJS.ProcessEnv): Lane[] {
  const v = (env.LIVE_SHADOW_LANES ?? 'vote').split(',').map((x) => x.trim().toLowerCase());
  return (['v2', 'vote'] as const).filter((l) => v.includes(l));
}

/** One read of the real account. On failure the previous balances are kept (marked by ok=false + lastOkAt). */
export async function syncAccount(
  client: Pick<IndodaxPrivateClient, 'getInfo' | 'openOrders'>,
  pricesFor: (assets: string[]) => Promise<Map<string, number>>,
  now: () => number,
  prev: LiveSnapshot | null,
  lanes: Lane[],
): Promise<LiveSnapshot> {
  const base = { version: 1 as const, mode: 'shadow' as const, shadow: prev?.shadow ?? [], lanes };
  try {
    const t0 = now();
    const info = await client.getInfo();
    const t1 = now();
    const openOrders = await client.openOrders();
    const names = [...info.assets.keys()];
    let prices = new Map<string, number>();
    try {
      prices = names.length ? await pricesFor(names) : prices;
    } catch {
      // valuation is best effort; balances are still shown
    }
    let equity = dec(info.idr.free).add(info.idr.hold);
    const unpriced: string[] = [];
    const assets = names.map((a) => {
      const b = info.assets.get(a)!;
      const px = prices.get(a);
      const qty = dec(b.free).add(b.hold);
      if (px === undefined || !(px > 0)) {
        unpriced.push(a);
        return { asset: a, free: b.free, hold: b.hold, priceIdr: null, valueIdr: null };
      }
      const v = qty.mul(px);
      equity = equity.add(v);
      return { asset: a, free: b.free, hold: b.hold, priceIdr: String(px), valueIdr: v.toFixed(0) };
    });
    return {
      ...base,
      at: t1,
      ok: true,
      error: null,
      lastOkAt: t1,
      clockDriftMs: info.serverTime > 0 ? Math.round((t0 + t1) / 2 - info.serverTime) : null,
      idr: info.idr,
      assets,
      equityIdr: equity.toFixed(0),
      unpriced,
      openOrders,
      keyFlags: info.flags,
    };
  } catch (e) {
    const err = e instanceof IndodaxApiError ? { code: e.code, message: e.message } : { code: 'error', message: String((e as Error).message ?? e).slice(0, 300) };
    return {
      ...base,
      at: now(),
      ok: false,
      error: err,
      lastOkAt: prev?.lastOkAt ?? null,
      clockDriftMs: prev?.clockDriftMs ?? null,
      idr: prev?.idr ?? null,
      assets: prev?.assets ?? [],
      equityIdr: prev?.equityIdr ?? null,
      unpriced: prev?.unpriced ?? [],
      openOrders: prev?.openOrders ?? [],
      keyFlags: prev?.keyFlags ?? null,
    };
  }
}

/**
 * The real-account version of every order a paper tick submitted: same fraction of equity (paper qty x real
 * equity / paper equity), floored to the exchange step, checked against the minimum order and the real free
 * balance. Sells cannot exceed what the real account holds.
 */
export function shadowOrders(
  report: TickReport,
  lane: Lane,
  rules: ReadonlyMap<string, { stepSize: string; minNotional: string }>,
  snap: LiveSnapshot | null,
  now: number,
  buyFeeRate: string,
): ShadowOrder[] {
  const out: ShadowOrder[] = [];
  for (const a of report.actions) {
    if ((a.action !== 'buy' && a.action !== 'sell') || !a.qty || !a.price) continue;
    const side = a.action;
    const price = dec(a.price);
    const paperQty = dec(a.qty);
    const paperEq = dec(report.equityIdr);
    const fresh = snap?.ok === true && snap.equityIdr !== null;
    const realEq = fresh ? dec(snap!.equityIdr!) : null;
    const row: ShadowOrder = {
      at: now,
      lane,
      symbol: a.symbol,
      side,
      reason: a.reason,
      paperQty: paperQty.toFixed(),
      limitPrice: price.toFixed(),
      paperEquityIdr: paperEq.toFixed(0),
      realEquityIdr: realEq ? realEq.toFixed(0) : null,
      realQty: '0',
      realNotionalIdr: '0',
      verdict: 'no_account_data',
      request: null,
    };
    const rule = rules.get(a.symbol);
    if (!realEq || !(paperEq.gt(0))) {
      out.push(row);
      continue;
    }
    if (!rule) {
      out.push({ ...row, verdict: 'no_market_rules' });
      continue;
    }
    let qty = floorToStep(paperQty.mul(realEq).div(paperEq), rule.stepSize);
    if (side === 'sell') {
      const held = snap!.assets.find((x) => x.asset === a.symbol.split('_')[0]);
      const free = held ? floorToStep(dec(held.free), rule.stepSize) : dec(0);
      qty = D.min(qty, free);
      if (free.isZero()) {
        out.push({ ...row, realQty: '0', verdict: 'insufficient_coin' });
        continue;
      }
    }
    const notional = qty.mul(price);
    row.realQty = qty.toFixed();
    row.realNotionalIdr = notional.toFixed(0);
    if (qty.isZero() || notional.lt(rule.minNotional)) {
      out.push({ ...row, verdict: 'below_minimum' });
      continue;
    }
    if (side === 'buy' && notional.mul(dec(1).add(buyFeeRate)).gt(snap!.idr?.free ?? '0')) {
      out.push({ ...row, verdict: 'insufficient_idr' });
      continue;
    }
    out.push({ ...row, verdict: 'would_send', request: tradeParams({ symbol: a.symbol, side, price, quantity: qty, clientOrderId: a.cid ?? `${lane}-${a.symbol}-${side}` }) });
  }
  return out;
}

/** Adds shadow orders to the snapshot (newest first, capped) and to the append-only log. */
export function recordShadow(dir: string, snap: LiveSnapshot, orders: ShadowOrder[]): LiveSnapshot {
  if (!orders.length) return snap;
  fs.appendFileSync(`${dir}/${SHADOW_LOG}`, orders.map((o) => JSON.stringify(o)).join('\n') + '\n');
  return { ...snap, shadow: [...orders.slice().reverse(), ...snap.shadow].slice(0, KEEP_SHADOW) };
}

export function writeSnapshot(dir: string, snap: LiveSnapshot): void {
  const tmp = `${dir}/${LIVE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(snap));
  fs.renameSync(tmp, `${dir}/${LIVE_FILE}`);
}

/** IDR price per coin: the latest live ticker (last hour), else the latest daily close. */
export async function pricesFromDb(url: string, assets: string[], now: number): Promise<Map<string, number>> {
  const syms = assets.map((a) => `${a}_idr`);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const out = new Map<string, number>();
    const c = await client.query<{ symbol: string; close: number }>(
      `select distinct on (symbol) symbol, close::float8 as close from md_candles where exchange = 'indodax' and "interval" = '1d' and symbol = any($1) order by symbol, open_time desc`,
      [syms],
    );
    for (const r of c.rows) out.set(r.symbol.replace(/_idr$/, ''), Number(r.close));
    const t = await client.query<{ symbol: string; last: number }>(
      `select distinct on (symbol) symbol, last::float8 as last from md_tickers where exchange = 'indodax' and symbol = any($1) and ts > $2 order by symbol, ts desc`,
      [syms, now - 3_600_000],
    );
    for (const r of t.rows) out.set(r.symbol.replace(/_idr$/, ''), Number(r.last));
    return out;
  } finally {
    await client.end();
  }
}
