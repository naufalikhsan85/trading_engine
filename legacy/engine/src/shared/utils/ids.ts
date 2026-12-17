import crypto from 'node:crypto';

/**
 * Generates a client order id used as an idempotency key on the exchange. Format: `aoh_<32 hex>`
 * (36 chars total), which satisfies Binance's `^[.A-Za-z0-9_-]{1,36}$` constraint. Storing this on
 * the order row lets boot recovery match an order that reached the exchange before a crash.
 */
export function generateClientOrderId(): string {
  return `aoh_${crypto.randomUUID().replace(/-/g, '')}`;
}
