import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pino } from 'pino';
import { Health } from '../health.js';
import { WsConnection, type WsFactory } from './wsSource.js';

class FakeWS {
  static instances: FakeWS[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  /** Half-open TCP: close() starts the closing handshake but the close event never arrives. */
  hang = false;
  constructor(readonly url: string) {
    FakeWS.instances.push(this);
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (!this.hang) this.onclose?.();
  }
  open(): void {
    this.onopen?.();
  }
  send(stream: string, data: unknown): void {
    this.onmessage?.({ data: JSON.stringify({ stream, data }) });
  }
}

const log = pino({ level: 'silent' });
const factory = FakeWS as unknown as WsFactory;

function make(over: { rotateAfterMs?: number; staleAfterMs?: number; watchdogMs?: number } = {}) {
  const health = new Health();
  const reconnected = vi.fn();
  const received = vi.fn();
  const conn = new WsConnection('t', 'wss://x', received, health, log, reconnected, { factory, ...over });
  return { conn, health, reconnected, received };
}

describe('WsConnection', () => {
  beforeEach(() => {
    FakeWS.instances = [];
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reconnects after a drop, signals reconnect only on the second open, and routes messages', () => {
    const { conn, reconnected, received, health } = make();
    conn.start();
    const first = FakeWS.instances[0]!;
    first.open();
    expect(reconnected).not.toHaveBeenCalled();
    first.send('btcusdt@kline_1m', { k: 1 });
    expect(received).toHaveBeenCalledWith('btcusdt@kline_1m', { k: 1 });

    first.close();
    expect(FakeWS.instances).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(FakeWS.instances).toHaveLength(2);
    FakeWS.instances[1]!.open();
    expect(reconnected).toHaveBeenCalledTimes(1);
    expect(health.snapshot().sources['binance:t']?.reconnects).toBe(1);
    conn.stop();
  });

  it('doubles the backoff while connections keep failing, capped at 60s', () => {
    const { conn } = make();
    conn.start();
    const delays: number[] = [];
    let expectedCount = 1;
    for (let i = 0; i < 9; i++) {
      FakeWS.instances.at(-1)!.close(); // never opened
      const delay = [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000][i]!;
      delays.push(delay);
      vi.advanceTimersByTime(delay - 1);
      expect(FakeWS.instances).toHaveLength(expectedCount);
      vi.advanceTimersByTime(1);
      expectedCount++;
      expect(FakeWS.instances).toHaveLength(expectedCount);
    }
    conn.stop();
  });

  it('resets the backoff after a connection that stayed up for 30s+', () => {
    const { conn } = make();
    conn.start();
    FakeWS.instances[0]!.close();
    vi.advanceTimersByTime(1000);
    FakeWS.instances[1]!.close();
    vi.advanceTimersByTime(2000);
    const third = FakeWS.instances[2]!;
    third.open();
    vi.advanceTimersByTime(31_000);
    third.close();
    vi.advanceTimersByTime(1000); // back to the base delay
    expect(FakeWS.instances).toHaveLength(4);
    conn.stop();
  });

  it('rotates the connection proactively and reconnects', () => {
    const { conn, reconnected } = make({ rotateAfterMs: 60_000 });
    conn.start();
    FakeWS.instances[0]!.open();
    vi.advanceTimersByTime(60_000);
    expect(FakeWS.instances[0]!.closed).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(FakeWS.instances).toHaveLength(2);
    FakeWS.instances[1]!.open();
    expect(reconnected).toHaveBeenCalledTimes(1);
    conn.stop();
  });

  it('recycles a connection that goes silent', () => {
    const { conn } = make({ staleAfterMs: 10_000, watchdogMs: 1000 });
    conn.start();
    const ws = FakeWS.instances[0]!;
    ws.open();
    vi.advanceTimersByTime(5000);
    ws.send('x', 1); // activity resets the clock
    vi.advanceTimersByTime(9000);
    expect(ws.closed).toBe(false);
    vi.advanceTimersByTime(2500);
    expect(ws.closed).toBe(true);
    conn.stop();
  });

  it('replaces a silent connection even when its close event never arrives (half-open TCP), once', () => {
    const { conn, health } = make({ staleAfterMs: 10_000, watchdogMs: 1000 });
    conn.start();
    const ws = FakeWS.instances[0]!;
    ws.hang = true;
    ws.open();
    vi.advanceTimersByTime(11_000);
    expect(ws.closed).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(FakeWS.instances).toHaveLength(2);
    const next = FakeWS.instances[1]!;
    next.open();
    // a late close event from the abandoned socket does not trigger a second reconnect
    ws.onclose?.();
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(5000);
      next.send('x', i);
    }
    expect(FakeWS.instances).toHaveLength(2);
    expect(next.closed).toBe(false);
    expect(health.snapshot().sources['binance:t']?.reconnects).toBe(1);
    conn.stop();
  });

  it('retries a connect attempt that never opens', () => {
    const { conn } = make({ staleAfterMs: 10_000, watchdogMs: 1000 });
    conn.start();
    FakeWS.instances[0]!.hang = true; // never opens, never closes
    vi.advanceTimersByTime(12_000);
    expect(FakeWS.instances).toHaveLength(2);
    conn.stop();
  });

  it('serverShutdown closes the socket, and stop() prevents any further reconnect', () => {
    const { conn } = make();
    conn.start();
    const ws = FakeWS.instances[0]!;
    ws.open();
    ws.onmessage?.({ data: JSON.stringify({ e: 'serverShutdown' }) });
    expect(ws.closed).toBe(true);
    conn.stop();
    vi.advanceTimersByTime(120_000);
    expect(FakeWS.instances).toHaveLength(1);
  });

  it('counts but survives a malformed message', () => {
    const { conn, health, received } = make();
    conn.start();
    const ws = FakeWS.instances[0]!;
    ws.open();
    ws.onmessage?.({ data: 'not json' });
    expect(received).not.toHaveBeenCalled();
    expect(health.snapshot().sources['binance:t']?.errors).toBe(1);
    conn.stop();
  });
});
