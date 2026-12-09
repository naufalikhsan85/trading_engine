import type { ExchangeName } from '../shared/enums/exchange.js';

/** The currency balances/PnL on each exchange are quoted in. */
export const QUOTE_ASSET: Record<ExchangeName, string> = {
  BINANCE: 'USDT',
  INDODAX: 'IDR',
};
