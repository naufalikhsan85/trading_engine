export const ORDER_STATUSES = [
  'PENDING',
  'PLACED',
  'PARTIAL',
  'FILLED',
  'CANCELLED',
  'REJECTED',
  'FAILED',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];
