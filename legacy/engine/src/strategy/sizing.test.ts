import { describe, expect, it } from 'vitest';
import { atrLevels, riskPerTradeQuantity } from './sizing.js';

describe('atrLevels', () => {
  it('places stop below and target above by ATR multiples', () => {
    const { stopLoss, takeProfit } = atrLevels(100, 2, 1.5, 3);
    expect(stopLoss).toBeCloseTo(97, 9); // 100 - 1.5*2
    expect(takeProfit).toBeCloseTo(106, 9); // 100 + 3*2
  });
});

describe('riskPerTradeQuantity', () => {
  it('risks exactly riskPct of equity over the stop distance', () => {
    // equity 10_000, risk 0.5% = 50; entry 100, stop 95 -> risk/unit 5 -> qty 10.
    const qty = riskPerTradeQuantity({ equity: 10_000, riskPct: 0.005, entryPrice: 100, stopPrice: 95 });
    expect(Number(qty)).toBeCloseTo(10, 6);
    // sanity: qty * (entry-stop) == risk budget
    expect(10 * (100 - 95)).toBeCloseTo(50, 6);
  });

  it('caps quantity by max notional fraction when the stop is very tight', () => {
    // entry 100, stop 99.99 -> risk/unit 0.01 -> uncapped qty = 50/0.01 = 5000 (notional 500k >> equity).
    const qty = riskPerTradeQuantity({
      equity: 10_000,
      riskPct: 0.005,
      entryPrice: 100,
      stopPrice: 99.99,
      maxNotionalFraction: 0.95,
    });
    // capped to 0.95*10_000/100 = 95
    expect(Number(qty)).toBeCloseTo(95, 6);
  });

  it('returns 0 when the stop is not below entry', () => {
    expect(riskPerTradeQuantity({ equity: 10_000, riskPct: 0.005, entryPrice: 100, stopPrice: 101 })).toBe('0');
  });
});
