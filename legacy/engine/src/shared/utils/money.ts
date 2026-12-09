import { Decimal } from 'decimal.js';

/** Notional value of a fill/position leg = price * quantity, in the instrument's quote currency. */
export function notionalValue(price: string, quantity: string): string {
  return new Decimal(price).mul(quantity).toFixed(2);
}

/** Formats a numeric string with thousands separators and 2 decimals for display (e.g. "9,923.00"). */
export function formatAmount(value: string): string {
  return Number(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}
