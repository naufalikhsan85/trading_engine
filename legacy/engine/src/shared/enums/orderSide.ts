export const ORDER_SIDES = ['BUY', 'SELL'] as const;

export type OrderSide = (typeof ORDER_SIDES)[number];
