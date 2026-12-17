import type { ExchangeId } from './market.js';

/**
 * Placeholder for the strategy -> executor boundary (stage 2/3). Strategy only produces
 * signals; the executor decides sizing, risk, and order placement.
 */
export interface Signal {
  exchange: ExchangeId;
  symbol: string;
  side: 'buy' | 'sell';
  createdAt: number;
  strategy: string;
  confidence: string | null;
}
