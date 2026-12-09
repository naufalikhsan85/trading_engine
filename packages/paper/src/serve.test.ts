import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { checkBasic, startServer } from './serve.js';

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const auth = { user: 'ops', passSha256: sha('s3cret-pass') };
const hdr = (u: string, p: string) => `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`;

describe('checkBasic', () => {
  it('accepts only the right user and password; fails closed on junk', () => {
    expect(checkBasic(hdr('ops', 's3cret-pass'), auth)).toBe(true);
    expect(checkBasic(hdr('ops', 'wrong'), auth)).toBe(false);
    expect(checkBasic(hdr('root', 's3cret-pass'), auth)).toBe(false);
    expect(checkBasic(undefined, auth)).toBe(false);
    expect(checkBasic('Bearer abc', auth)).toBe(false);
    expect(checkBasic('Basic !!!', auth)).toBe(false);
    expect(checkBasic(hdr('ops', ''), auth)).toBe(false);
  });
});

describe('server', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-serve-'));
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, ledgerEvents: [{ type: 'deposit', idr: '10000000' }], journal: [], venue: {}, stops: {}, lastAsOf: null, day: null, reports: [] }));
  const srv = startServer({ stateFile: file, port: 0, auth });
  const port = (srv.address() as AddressInfo).port;
  afterAll(() => srv.close());

  it('401 without credentials, 200 with them, security headers set, /healthz open', async () => {
    const base = `http://127.0.0.1:${port}`;
    expect((await fetch(`${base}/`)).status).toBe(401);
    const ok = await fetch(`${base}/`, { headers: { Authorization: hdr('ops', 's3cret-pass') } });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain('Indodax Paper Monitor');
    expect(ok.headers.get('x-frame-options')).toBe('DENY');
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
    expect((await fetch(`${base}/state.json`, { headers: { Authorization: hdr('ops', 's3cret-pass') } })).status).toBe(404);
  });

  it('refuses to start without credentials', () => {
    expect(() => startServer({ stateFile: file, port: 0, auth: { user: '', passSha256: 'x' } })).toThrow(/refusing/);
  });
});
