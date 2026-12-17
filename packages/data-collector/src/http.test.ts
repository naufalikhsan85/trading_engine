import { describe, expect, it } from 'vitest';
import { EndpointBlocklist } from './http.js';

describe('EndpointBlocklist', () => {
  it('blocks an endpoint for 5 minutes, doubles on repeat, caps at an hour, and resets on success', () => {
    let now = 0;
    const b = new EndpointBlocklist(() => now);
    expect(b.remainingMs('a')).toBe(0);
    expect(b.block('a')).toBe(300_000);
    expect(b.remainingMs('a')).toBe(300_000);
    now = 300_001;
    expect(b.remainingMs('a')).toBe(0);
    expect(b.block('a')).toBe(600_000);
    for (let i = 0; i < 6; i++) b.block('a');
    expect(b.block('a')).toBe(3_600_000);
    b.clear('a');
    expect(b.block('a')).toBe(300_000);
  });

  it('is per endpoint: blocking one leaves the others untouched', () => {
    const b = new EndpointBlocklist(() => 0);
    b.block('indodax /tradingview/history_v2');
    expect(b.remainingMs('indodax /api/ticker_all')).toBe(0);
    expect(b.remainingMs('indodax /tradingview/history_v2')).toBeGreaterThan(0);
  });
});
