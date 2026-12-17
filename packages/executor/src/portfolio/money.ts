import { Decimal } from 'decimal.js';

/** Isolated Decimal constructor: 40 significant digits, round half up. No binary floats touch money. */
export const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type Dec = InstanceType<typeof D>;
export type DecInput = string | number | Dec;
export const ZERO = new D(0);
export const dec = (v: DecInput): Dec => new D(v);

/** Floors `qty` to a multiple of `step` (exchange precision); step 0 leaves it unchanged. */
export function floorToStep(qty: Dec, step: DecInput): Dec {
  const s = dec(step);
  return s.lte(0) ? qty : qty.div(s).floor().mul(s);
}
