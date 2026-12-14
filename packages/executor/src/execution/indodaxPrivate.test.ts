import { describe, expect, it } from 'vitest';
import { IndodaxApiError, IndodaxPrivateClient, exchangeClientId, signBody, tradeParams } from './indodaxPrivate.js';

const creds = { key: 'KEY-ABC', secret: 'test-secret-123' };

/** Fake fetch: records the request, answers with the given status and body. */
function fakeFetch(status: number, body: unknown, contentType = 'application/json') {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': contentType } });
  };
  return { f: f as typeof fetch, calls };
}

describe('signBody', () => {
  it('is HMAC-SHA512 over the exact body, lowercase hex (vector computed independently)', () => {
    expect(signBody('method=getInfo&timestamp=1797230000000', 'test-secret-123')).toBe(
      'b136e64cf01a3b7f3dfaf245aa7f379bebd5550ba56d79937dac188f322453da20ceb53ef78e20b73211e520ee380b1db38d22f4f619cc468e1eda518ad351fc',
    );
  });
});

describe('IndodaxPrivateClient (read-only)', () => {
  it('getInfo: signed POST to /tapi, balances parsed (numbers or strings), zero balances dropped, server time in ms', async () => {
    const { f, calls } = fakeFetch(200, {
      success: 1,
      return: {
        server_time: 1797230001,
        balance: { idr: 1500000, btc: '0.00100000', eth: '0.00000000', pepe: '120000.5' },
        balance_hold: { idr: 250000, btc: '0.00000000', eth: '0.00000000', pepe: '0' },
        name: 'should not be kept',
        email: 'x@example.com',
      },
    });
    const c = new IndodaxPrivateClient(creds, { fetch: f, now: () => 1797230000000 });
    const info = await c.getInfo();
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe('https://indodax.com/tapi');
    expect(init.method).toBe('POST');
    const body = String(init.body);
    expect(body).toBe('method=getInfo&timestamp=1797230000000');
    const h = init.headers as Record<string, string>;
    expect(h.Key).toBe('KEY-ABC');
    expect(h.Sign).toBe(signBody(body, creds.secret));
    expect(h['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(info.serverTime).toBe(1797230001000);
    expect(info.idr).toEqual({ free: '1500000', hold: '250000' });
    expect([...info.assets.entries()]).toEqual([
      ['btc', { free: '0.001', hold: '0' }],
      ['pepe', { free: '120000.5', hold: '0' }],
    ]);
    expect(JSON.stringify(info)).not.toContain('example.com');
  });

  it('openOrders: flattens the per-pair object and reads coin or IDR denominated amounts', async () => {
    const { f, calls } = fakeFetch(200, {
      success: 1,
      return: {
        orders: {
          btc_idr: [{ order_id: '11', client_order_id: 'vote-x', submit_time: '1797200000', price: '880000000', type: 'buy', order_type: 'limit', order_idr: '500000', remain_idr: '500000' }],
          pepe_idr: [{ order_id: '12', client_order_id: null, submit_time: '1797200100', price: '0.07', type: 'sell', order_type: 'limit', order_pepe: '1000', remain_pepe: '400' }],
        },
      },
    });
    const c = new IndodaxPrivateClient(creds, { fetch: f, now: () => 1 });
    const o = await c.openOrders();
    expect(String(calls[0]!.init.body)).toBe('method=openOrders&timestamp=1');
    expect(o).toEqual([
      { orderId: '11', clientOrderId: 'vote-x', pair: 'btc_idr', side: 'buy', price: '880000000', orderType: 'limit', submitTime: 1797200000000, amount: '500000', remain: '500000', unit: 'idr' },
      { orderId: '12', clientOrderId: null, pair: 'pepe_idr', side: 'sell', price: '0.07', orderType: 'limit', submitTime: 1797200100000, amount: '1000', remain: '400', unit: 'pepe' },
    ]);
  });

  it('orderByClientId: null when the exchange does not know the id', async () => {
    const { f, calls } = fakeFetch(200, { success: 0, error: 'Order not found', error_code: 'order_not_found' });
    const c = new IndodaxPrivateClient(creds, { fetch: f, now: () => 5 });
    expect(await c.orderByClientId('vote-2026-12-14-btc_idr-buy')).toBeNull();
    expect(String(calls[0]!.init.body)).toBe('method=getOrderByClientOrderId&timestamp=5&client_order_id=vote-2026-12-14-btc_idr-buy');
  });

  it('errors carry the exchange message and code; an HTML 403 is reported as blocked, never retried around', async () => {
    const bad = new IndodaxPrivateClient(creds, { fetch: fakeFetch(200, { success: 0, error: 'Invalid credentials. API not found or session has expired.', error_code: 'invalid_credentials' }).f, now: () => 1 });
    await expect(bad.getInfo()).rejects.toMatchObject({ name: 'IndodaxApiError', code: 'invalid_credentials', message: expect.stringContaining('Invalid credentials') });
    const blocked = new IndodaxPrivateClient(creds, { fetch: fakeFetch(403, '<html>Attention Required</html>', 'text/html').f, now: () => 1 });
    await expect(blocked.getInfo()).rejects.toMatchObject({ code: 'http_403', status: 403 });
    const limited = new IndodaxPrivateClient(creds, { fetch: fakeFetch(429, { success: 0, error: 'too many', error_code: 'too_many_requests' }).f, now: () => 1 });
    await expect(limited.openOrders()).rejects.toBeInstanceOf(IndodaxApiError);
  });

  it('shadow phase: the client cannot send trade or cancel requests at all', async () => {
    const { f, calls } = fakeFetch(200, { success: 1, return: {} });
    const c = new IndodaxPrivateClient(creds, { fetch: f, now: () => 1 });
    for (const m of ['trade', 'cancelOrder', 'cancelByClientOrderId', 'withdrawCoin']) {
      await expect((c as unknown as { call(m: string): Promise<unknown> }).call(m)).rejects.toThrow(/not allowed/);
    }
    expect(calls).toHaveLength(0);
    expect('trade' in c).toBe(false);
    expect('cancelOrder' in c).toBe(false);
  });

  it('refuses to start without both key and secret', () => {
    expect(() => new IndodaxPrivateClient({ key: '', secret: 'x' })).toThrow(/key and secret/);
    expect(() => new IndodaxPrivateClient({ key: 'x', secret: '' })).toThrow(/key and secret/);
  });
});

describe('tradeParams (what the live venue WOULD send; nothing sends it in the shadow phase)', () => {
  it('limit GTC order sized in coin for both sides, as the docs recommend', () => {
    expect(tradeParams({ symbol: 'pepe_idr', side: 'buy', price: '0.0671', quantity: '150000', clientOrderId: 'vote-2026-12-14-pepe_idr-buy' })).toEqual({
      pair: 'pepe_idr',
      type: 'buy',
      price: '0.0671',
      pepe: '150000',
      order_type: 'limit',
      time_in_force: 'GTC',
      client_order_id: 'vote-2026-12-14-pepe_idr-buy',
    });
    expect(tradeParams({ symbol: 'btc_idr', side: 'sell', price: '879000000', quantity: '0.0012', clientOrderId: 'v2-2026-12-14-btc_idr-sell' })).toMatchObject({ type: 'sell', btc: '0.0012', price: '879000000' });
  });

  it('client order ids: kept when valid, otherwise a deterministic hash within 36 chars of [A-Za-z0-9_-]', () => {
    expect(exchangeClientId('vote-2026-12-14-sol_idr-buy')).toBe('vote-2026-12-14-sol_idr-buy');
    const long = 'vote-2026-12-14-averyveryverylongcoin_idr-buy';
    const h = exchangeClientId(long);
    expect(h).toMatch(/^[A-Za-z0-9_-]{1,36}$/);
    expect(h).toBe(exchangeClientId(long));
    expect(h).not.toBe(exchangeClientId(`${long}x`));
    expect(exchangeClientId('vote:2026/12/14')).toMatch(/^[A-Za-z0-9_-]{1,36}$/);
  });
});
