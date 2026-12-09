import { describe, it, expect } from 'vitest';
import { Decimal } from 'decimal.js';
import { levelKeyId, makeClientOrderId, parseClientOrderId } from './gridEngine.js';

describe('gridEngine helpers', () => {
  it('levelKeyId is stable per side/level', () => {
    expect(levelKeyId('BUY', 1)).toBe('BUY:1');
    expect(levelKeyId('SELL', 2)).toBe('SELL:2');
    expect(levelKeyId('BUY', 1)).not.toBe(levelKeyId('SELL', 1));
  });

  it('makeClientOrderId round-trips through parseClientOrderId', () => {
    const id = makeClientOrderId('BTCUSDT', 'BUY', 2, 12345);
    expect(id.length).toBeLessThanOrEqual(36);
    expect(parseClientOrderId(id)).toEqual({ side: 'BUY', levelIndex: 2 });

    const sellId = makeClientOrderId('BTCUSDT', 'SELL', 3, 999999999999);
    expect(parseClientOrderId(sellId)).toEqual({ side: 'SELL', levelIndex: 3 });
  });

  it('parseClientOrderId rejects unrelated ids', () => {
    expect(parseClientOrderId('not-a-grid-id')).toBeNull();
    expect(parseClientOrderId('gb_BTCUSDT_B')).toBeNull();
  });
});

describe('tick/step rounding (toward maker side)', () => {
  const roundToStep = (value: Decimal, step: Decimal, mode: Decimal.Rounding): Decimal =>
    value.dividedBy(step).toDecimalPlaces(0, mode).times(step);

  it('rounds BUY price down to tickSize', () => {
    const price = roundToStep(new Decimal('100.237'), new Decimal('0.01'), Decimal.ROUND_DOWN);
    expect(price.toString()).toBe('100.23');
  });

  it('rounds SELL price up to tickSize', () => {
    const price = roundToStep(new Decimal('100.231'), new Decimal('0.01'), Decimal.ROUND_UP);
    expect(price.toString()).toBe('100.24');
  });

  it('rounds qty down to stepSize', () => {
    const qty = roundToStep(new Decimal('0.0019999'), new Decimal('0.0001'), Decimal.ROUND_DOWN);
    expect(qty.toString()).toBe('0.0019');
  });

  it('skew ratio clamps to [-1, 1]', () => {
    const clamp = (v: Decimal) => Decimal.min(1, Decimal.max(-1, v));
    expect(clamp(new Decimal(2)).toString()).toBe('1');
    expect(clamp(new Decimal(-2)).toString()).toBe('-1');
    expect(clamp(new Decimal(0.5)).toString()).toBe('0.5');
  });
});
