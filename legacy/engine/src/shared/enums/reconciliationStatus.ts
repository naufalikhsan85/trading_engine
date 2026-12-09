export const RECONCILIATION_STATUSES = ['SUCCESS', 'WARNING', 'FAILED'] as const;

export type ReconciliationStatus = (typeof RECONCILIATION_STATUSES)[number];
