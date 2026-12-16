import { describe, expect, it } from 'vitest';
import { IndodaxApiError, IndodaxPrivateClient, exchangeClientId, pairFromV2, signQuery, tradeParams, v2Symbol } from './indodaxPrivate.js';

const creds = { key: 'KEY-ABC', secret: 'test-secret-123' };

/** Fake fetch: records the request, answers with the given status, body and headers. */
function fakeFetch(status: number, body: unknown, headers: Record<string, string> = { 'Content-Type': 'application/json' }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
  };
  return { f: f as typeof fetch, calls };
}

describe('signQuery', () => {
  it('is HMAC-SHA256 over the exact query string, lowercase hex (vector computed independently)', () => {
    expect(signQuery('timestamp=1797400000000&recvWindow=5000', 'test-secret-123')).toBe('8497099118776c97f1da7cc29e96672e53ad0f9f8692a899edb8d565457d4ee6');
  });
});

describe('symbols', () => {
  it('v2 symbols have no separator', () => {
    expect(v2Symbol('btc_idr')).toBe('btcidr');
    expect(pairFromV2('btcidr')).toBe('btc_idr');
    expect(pairFromV2('PEPEIDR')).toBe('pepe_idr');
    expect(pairFromV2('ethusdt')).toBe('eth_usdt');
  });
});

describe('IndodaxPrivateClient (TAPI v2, read-only)', () => {
  it('account: signed GET with key header, balances parsed, zero balances and the account id dropped, clock from Date', async () => {
    const { f, calls } = fakeFetch(
      200,
      {
        canTrade: true,
        canWithdraw: false,
        canWithdrawFiat: false,
        accountType: 'x',
        uid: 'should-not-be-kept-123',
        balances: [
          { asset: 'IDR', free: '1500000', locked: '250000' },
          { asset: 'btc', free: '0.00100000', locked: '0' },
          { asset: 'eth', free: '0', locked: '0' },
          { asset: 'pepe', free: '120000.5', locked: '0' },
        ],
      },
      { 'Content-Type': 'application/json', Date: 'Wed, 16 Dec 2026 01:00:00 GMT' },
    );
    const c = new IndodaxPrivateClient(creds, { fetch: f, now: () => 1797400000000 });
    const info = await c.getInfo();
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe('https://api.indodax.com/api/v2/account?timestamp=1797400000000&recvWindow=5000');
    expect(init.method).toBe('GET');
    const h = init.headers as Record<string, string>;
    expect(h['X-APIKEY']).toBe('KEY-ABC');
    expect(h.Sign).toBe(signQuery('timestamp=1797400000000&recvWindow=5000', creds.secret));
    expect(info.serverTime).toBe(Date.parse('2026-12-16T01:00:00Z') + 500);
    expect(info.idr).toEqual({ free: '1500000', hold: '250000' });
    expect([...info.assets.entries()]).toEqual([
      ['btc', { free: '0.001', hold: '0' }],
      ['pepe', { free: '120000.5', hold: '0' }],
    ]);
    expect(info.flags).toEqual({ canTrade: true, canWithdraw: false, canWithdrawFiat: false });
    expect(JSON.stringify({ ...info, assets: [...info.assets] })).not.toContain('should-not-be-kept');
  });

  it('openOrders: v2 array mapped to pairs with remaining quantity', async () => {
    const { f, calls } = fakeFetch(200, [
      { symbol: 'btcidr', orderId: 6423, clientOrderId: 'vote-x', side: 'BUY', price: '880000000', origQty: '0.001', executedQty: '0.0004', status: 'NEW', type: 'LIMIT', time: 1797200000000 },
      { symbol: 'pepeidr', orderId: 6424, clientOrderId: '', side: 'SELL', price: '0.07', origQty: '1000', executedQty: '0', status: 'NEW', type: 'LIMIT', time: 1797200100000 },
    ]);
    const c = new IndodaxPrivateClient(creds, { fetch: f, now: () => 1 });
    const o = await c.openOrders();
    expect(calls[0]!.url).toBe('https://api.indodax.com/api/v2/openOrders?timestamp=1&recvWindow=5000');
    expect(o).toEqual([
      { orderId: '6423', clientOrderId: 'vote-x', pair: 'btc_idr', side: 'buy', price: '880000000', orderType: 'limit', submitTime: 1797200000000, amount: '0.001', remain: '0.0006', unit: 'btc' },
      { orderId: '6424', clientOrderId: null, pair: 'pepe_idr', side: 'sell', price: '0.07', orderType: 'limit', submitTime: 1797200100000, amount: '1000', remain: '1000', unit: 'pepe' },
    ]);
  });

  it('orderByClientId: null when the exchange does not know the id', async () => {
    const { f, calls } = fakeFetch(404, { code: -2013, msg: 'Order does not exist.' });
    const c = new IndodaxPrivateClient(creds, { fetch: f, now: () => 5 });
    expect(await c.orderByClientId('btc_idr', 'vote-2026-12-14-btc_idr-buy')).toBeNull();
    expect(calls[0]!.url).toBe('https://api.indodax.com/api/v2/order?symbol=btcidr&origClientOrderId=vote-2026-12-14-btc_idr-buy&timestamp=5&recvWindow=5000');
  });

  it('errors map to stable codes; an HTML 403 is reported as blocked, never worked around', async () => {
    const err = (status: number, body: unknown, ct = 'application/json') => new IndodaxPrivateClient(creds, { fetch: fakeFetch(status, body, { 'Content-Type': ct }).f, now: () => 1 });
    await expect(err(400, { code: -1022, msg: 'Invalid nonce/signature.' }).getInfo()).rejects.toMatchObject({ name: 'IndodaxApiError', code: 'bad_sign', status: 400 });
    await expect(err(401, { code: -1002, msg: 'Invalid credentials.' }).getInfo()).rejects.toMatchObject({ code: 'invalid_credentials' });
    await expect(err(403, { code: -2015, msg: 'Access denied' }).getInfo()).rejects.toMatchObject({ code: 'access_denied' });
    await expect(err(429, { code: -1003, msg: 'Too many requests' }).openOrders()).rejects.toMatchObject({ code: 'too_many_requests' });
    await expect(err(400, { code: -1999, msg: 'odd' }).getInfo()).rejects.toMatchObject({ code: 'code_-1999' });
    await expect(err(403, '<html>Attention Required</html>', 'text/html').getInfo()).rejects.toMatchObject({ code: 'http_403', status: 403 });
    await expect(err(500, { msg: 'boom' }).getInfo()).rejects.toBeInstanceOf(IndodaxApiError);
  });

  it('shadow phase: anything but a GET on the read paths is refused before a request is made', async () => {
    const { f, calls } = fakeFetch(200, {});
    const c = new IndodaxPrivateClient(creds, { fetch: f, now: () => 1 }) as unknown as { call(m: string, p: string): Promise<unknown> };
    await expect(c.call('POST', '/api/v2/order')).rejects.toThrow(/not allowed/);
    await expect(c.call('DELETE', '/api/v2/order')).rejects.toThrow(/not allowed/);
    await expect(c.call('GET', '/api/v2/capital/config/getall')).rejects.toThrow(/not allowed/);
    expect(calls).toHaveLength(0);
    expect('placeOrder' in c).toBe(false);
    expect('cancelOrder' in c).toBe(false);
  });

  it('refuses to start without both key and secret', () => {
    expect(() => new IndodaxPrivateClient({ key: '', secret: 'x' })).toThrow(/key and secret/);
    expect(() => new IndodaxPrivateClient({ key: 'x', secret: '' })).toThrow(/key and secret/);
  });
});

describe('tradeParams (what the live venue WOULD send; nothing sends it in the shadow phase)', () => {
  it('v2 limit GTC order sized in coin', () => {
    expect(tradeParams({ symbol: 'pepe_idr', side: 'buy', price: '0.0671', quantity: '150000', clientOrderId: 'vote-2026-12-14-pepe_idr-buy' })).toEqual({
      symbol: 'pepeidr',
      side: 'BUY',
      type: 'LIMIT',
      price: '0.0671',
      quantity: '150000',
      timeInForce: 'GTC',
      newClientOrderId: 'vote-2026-12-14-pepe_idr-buy',
    });
    expect(tradeParams({ symbol: 'btc_idr', side: 'sell', price: '879000000', quantity: '0.0012', clientOrderId: 'v2-x' })).toMatchObject({ side: 'SELL', quantity: '0.0012' });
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
