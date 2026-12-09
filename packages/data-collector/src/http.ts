import type { Logger } from 'pino';
import type { TokenBucket } from './rateLimiter.js';

export class ExchangeBanError extends Error {}
export class EndpointBlockedError extends Error {}

const FIRST_BLOCK_MS = 5 * 60_000;
const MAX_BLOCK_MS = 60 * 60_000;

/**
 * Circuit breaker per endpoint. A 403 means the server (or its WAF) is refusing us; retrying
 * only adds load and risks a wider block, so the endpoint is left alone for 5 minutes,
 * doubling up to an hour on repeated refusals, and reset by the first success.
 */
export class EndpointBlocklist {
  private readonly state = new Map<string, { until: number; backoff: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  remainingMs(label: string): number {
    const s = this.state.get(label);
    return s ? Math.max(0, s.until - this.now()) : 0;
  }

  /** Returns the new block duration in ms. */
  block(label: string): number {
    const prev = this.state.get(label);
    const backoff = prev ? Math.min(MAX_BLOCK_MS, prev.backoff * 2) : FIRST_BLOCK_MS;
    this.state.set(label, { until: this.now() + backoff, backoff });
    return backoff;
  }

  clear(label: string): void {
    this.state.delete(label);
  }
}

export const endpointBlocklist = new EndpointBlocklist();

export interface FetchJsonOptions {
  limiter: TokenBucket;
  weight: number;
  log: Logger;
  label: string;
  maxRetries?: number;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * GET JSON through a shared rate limiter. 429 pauses the limiter and retries; 418 (IP ban)
 * pauses for the ban period and throws without retrying, so a ban is never extended.
 */
export async function fetchJson<T>(url: string, opts: FetchJsonOptions): Promise<T> {
  const maxRetries = opts.maxRetries ?? 3;
  const blockedFor = endpointBlocklist.remainingMs(opts.label);
  if (blockedFor > 0) throw new EndpointBlockedError(`${opts.label}: paused for ${Math.ceil(blockedFor / 1000)}s after HTTP 403`);
  for (let attempt = 0; ; attempt++) {
    await opts.limiter.take(opts.weight);
    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    } catch (err) {
      if (attempt < maxRetries) {
        await sleep(2 ** attempt * 500);
        continue;
      }
      throw err;
    }

    const retryAfterSec = Number(res.headers.get('Retry-After'));
    const retryAfterMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : 0;

    if (res.status === 418) {
      const pauseMs = retryAfterMs || 120_000;
      opts.limiter.pause(pauseMs);
      opts.log.error({ label: opts.label, pauseMs }, 'IP banned (418), pausing all requests');
      throw new ExchangeBanError(`${opts.label}: HTTP 418`);
    }
    if (res.status === 403) {
      const pauseMs = endpointBlocklist.block(opts.label);
      opts.log.warn({ label: opts.label, pauseMs }, 'HTTP 403, endpoint refused us; pausing it (not retrying, not working around)');
      throw new Error(`${opts.label}: HTTP 403`);
    }
    if (res.status === 429 && attempt < maxRetries) {
      const pauseMs = retryAfterMs || 2 ** attempt * 2000;
      opts.limiter.pause(pauseMs);
      opts.log.warn({ label: opts.label, pauseMs }, 'rate limited (429), backing off');
      continue;
    }
    if (res.status >= 500 && attempt < maxRetries) {
      await sleep(2 ** attempt * 500);
      continue;
    }

    const body = (await res.json().catch(() => null)) as unknown;
    if (!res.ok) throw new Error(`${opts.label}: HTTP ${res.status} ${JSON.stringify(body)}`);
    endpointBlocklist.clear(opts.label);
    return body as T;
  }
}
