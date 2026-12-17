import crypto from 'node:crypto';
import { config } from '../../config/config.js';
import { logger } from '../../shared/utils/logger.js';

export interface BinanceClientOptions {
  apiKey?: string;
  privateKey?: string;
  useTestnet?: boolean;
}

/** Widen the signed-request validity window so minor VPS clock drift doesn't get orders rejected (-1021). */
const RECV_WINDOW_MS = 10_000;
/** Retries for transient rate-limit / server errors before giving up. */
const MAX_RETRIES = 3;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class BinanceClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly privateKey: crypto.KeyObject | null;

  constructor(options: BinanceClientOptions = {}) {
    const apiKey = options.apiKey ?? config.BINANCE_API_KEY;
    const privateKey = options.privateKey ?? config.BINANCE_PRIVATE_KEY;
    const useTestnet = options.useTestnet ?? config.BINANCE_USE_TESTNET;

    this.baseUrl = useTestnet ? 'https://testnet.binance.vision' : 'https://api.binance.com';
    this.apiKey = apiKey;
    this.privateKey = privateKey ? crypto.createPrivateKey(privateKey.replace(/\\n/g, '\n')) : null;
  }

  async publicGet<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    const query = new URLSearchParams(params).toString();
    const url = `${this.baseUrl}${path}${query ? `?${query}` : ''}`;
    return this.request<T>(url, 'GET');
  }

  async signedRequest<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    params: Record<string, string> = {},
  ): Promise<T> {
    if (!this.privateKey) {
      throw new Error('Binance private key not configured');
    }
    const timestamp = Date.now().toString();
    const query = new URLSearchParams({
      ...params,
      recvWindow: RECV_WINDOW_MS.toString(),
      timestamp,
    }).toString();
    const signature = crypto.sign(null, Buffer.from(query), this.privateKey).toString('base64');
    const url = `${this.baseUrl}${path}?${query}&signature=${encodeURIComponent(signature)}`;
    return this.request<T>(url, method);
  }

  private async request<T>(url: string, method: string): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(url, {
        method,
        headers: this.apiKey ? { 'X-MBX-APIKEY': this.apiKey } : {},
      });

      // Back off and retry on rate-limit (429), IP ban (418), or transient server errors (5xx).
      if ((response.status === 429 || response.status === 418 || response.status >= 500) && attempt < MAX_RETRIES) {
        const retryAfter = Number(response.headers.get('Retry-After'));
        const delayMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2 ** attempt * 500;
        logger.warn({ status: response.status, attempt, delayMs }, 'Binance throttled/transient error, backing off');
        await sleep(delayMs);
        continue;
      }

      const body = (await response.json()) as unknown;
      if (!response.ok) {
        throw new Error(`Binance API error ${response.status}: ${JSON.stringify(body)}`);
      }
      return body as T;
    }
  }
}
