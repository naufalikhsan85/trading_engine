export const EXCHANGES = ['BINANCE', 'INDODAX'] as const;

export type ExchangeName = (typeof EXCHANGES)[number];
