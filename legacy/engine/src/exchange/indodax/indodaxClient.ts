import crypto from 'node:crypto';
import { config } from '../../config/config.js';

const BASE_URL = 'https://indodax.com';

export class IndodaxClient {
  private readonly apiKey: string;
  private readonly secretKey: string;

  constructor() {
    this.apiKey = config.INDODAX_API_KEY;
    this.secretKey = config.INDODAX_API_SECRET;
  }

  async publicGet<T>(path: string): Promise<T> {
    const response = await fetch(`${BASE_URL}${path}`);
    const body = (await response.json()) as unknown;
    if (!response.ok) {
      throw new Error(`Indodax API error ${response.status}: ${JSON.stringify(body)}`);
    }
    return body as T;
  }

  async privatePost<T>(method: string, params: Record<string, string> = {}): Promise<T> {
    if (!this.apiKey || !this.secretKey) {
      throw new Error('Indodax API credentials not configured');
    }

    const nonce = Date.now().toString();
    const body = new URLSearchParams({ ...params, method, nonce });
    const sign = crypto.createHmac('sha512', this.secretKey).update(body.toString()).digest('hex');

    const response = await fetch(`${BASE_URL}/tapi`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Key: this.apiKey,
        Sign: sign,
      },
      body: body.toString(),
    });

    const result = (await response.json()) as { success: 0 | 1; return?: T; error?: string };
    if (!response.ok || result.success !== 1) {
      throw new Error(`Indodax TAPI error: ${result.error ?? 'unknown error'}`);
    }
    return result.return as T;
  }
}
