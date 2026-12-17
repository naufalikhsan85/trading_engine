export const EXCHANGE_HEALTH_STATUSES = ['HEALTHY', 'DEGRADED', 'OFFLINE'] as const;

export type ExchangeHealthStatus = (typeof EXCHANGE_HEALTH_STATUSES)[number];
