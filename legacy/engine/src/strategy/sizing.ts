import { Decimal } from 'decimal.js';

/**
 * ATR-based protective levels for a long entry. The stop sits `atrMultStop` ATRs below entry; the
 * target `atrMultTarget` ATRs above. Volatility-scaled levels give a consistent risk geometry across
 * calm and wild markets (a fixed % stop is too tight in high vol and too loose in low vol).
 */
export function atrLevels(
  entryPrice: number,
  atr: number,
  atrMultStop: number,
  atrMultTarget: number,
): { stopLoss: number; takeProfit: number } {
  const entry = new Decimal(entryPrice);
  const a = new Decimal(atr);
  return {
    stopLoss: entry.sub(a.mul(atrMultStop)).toNumber(),
    takeProfit: entry.add(a.mul(atrMultTarget)).toNumber(),
  };
}

/**
 * Risk-per-trade position sizing: risk a fixed fraction of equity (e.g. 0.5%) on the distance from
 * entry to stop, so every trade risks the same currency amount regardless of the stop width.
 *   qty = (equity * riskPct) / (entry - stop)
 * Returns 0 if the stop is not below entry or inputs are invalid. The result is additionally capped
 * so the position notional never exceeds `maxNotionalFraction` of equity (avoids absurd size when
 * the stop is extremely tight).
 */
export function riskPerTradeQuantity(params: {
  equity: number;
  riskPct: number;
  entryPrice: number;
  stopPrice: number;
  maxNotionalFraction?: number;
}): string {
  const equity = new Decimal(params.equity);
  const entry = new Decimal(params.entryPrice);
  const stop = new Decimal(params.stopPrice);
  const riskPerUnit = entry.sub(stop);

  if (equity.lte(0) || entry.lte(0) || riskPerUnit.lte(0)) return '0';

  const riskBudget = equity.mul(params.riskPct);
  let qty = riskBudget.div(riskPerUnit);

  const maxFraction = params.maxNotionalFraction ?? 1;
  const maxQtyByNotional = equity.mul(maxFraction).div(entry);
  if (qty.gt(maxQtyByNotional)) qty = maxQtyByNotional;

  return qty.toFixed(8);
}
