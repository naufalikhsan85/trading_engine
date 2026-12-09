import dotenv from 'dotenv';
import { createPgReader } from '@algo/strategy';
import type { Bar } from '@algo/strategy';
import type { OrderBook } from '@algo/executor';
import { defaultConfig, LEGACY_FEES } from './config.js';
import { runTick } from './loop.js';
import fs from 'node:fs';
import { renderDashboard } from './dashboard.js';
import { initCapital, loadState, newRuntime, saveState, snapshot } from './state.js';

/**
 * Usage:
 *   paper init --capital=10000000 [--state=paper-state.json]
 *   paper tick [--dry]            one daily decision (idempotent per bar); --dry does not save state
 *   paper report                  last tick + equity history
 * PAPER ONLY: reads market data (DB + public Indodax depth), places no real orders, holds no keys.
 */
const [cmd = 'help', ...rest] = process.argv.slice(2);
const flag = (k: string): string | undefined => rest.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
const has = (k: string): boolean => rest.includes(`--${k}`);
const stateFile = flag('state') ?? 'paper-state.json';
const envFile = flag('env');
dotenv.config({ ...(envFile ? { path: envFile } : {}), quiet: true });
/** --db-host=IP swaps only the host of DATABASE_URL (the VM's address changed once; the rest stays in the env file). */
function dbUrl(): string | undefined {
  const u = process.env.DATABASE_URL;
  const h = flag('db-host');
  return u && h ? u.replace(/@[^:/]+(:\d+\/)/, `@${h}$1`) : u;
}
const DAY = 86_400_000;
const STABLES = new Set(['usdt', 'usdc', 'dai', 'tusd', 'busd', 'xaut', 'paxg']);

async function fetchBook(symbol: string): Promise<OrderBook | null> {
  const url = `https://indodax.com/api/depth/${symbol.replace('_', '')}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (res.status !== 200) {
    console.error(`depth ${symbol}: HTTP ${res.status} (not retried)`);
    return null;
  }
  const j = (await res.json()) as { buy?: [string, string][]; sell?: [string, string][] };
  const lv = (r: [string, string][] | undefined) => (r ?? []).map(([p, q]) => [String(p), String(q)] as const);
  return {
    symbol,
    bids: lv(j.buy).sort((a, b) => Number(b[0]) - Number(a[0])),
    asks: lv(j.sell).sort((a, b) => Number(a[0]) - Number(b[0])),
    at: Date.now(),
  };
}

if (cmd === 'init') {
  const cap = flag('capital');
  if (!cap) throw new Error('--capital=<IDR> required');
  if (loadState(stateFile)) throw new Error(`${stateFile} already exists`);
  const cfg = defaultConfig({ approved: new Set(), markets: new Map() });
  const rt = newRuntime(cfg, Date.now, null);
  initCapital(rt, cap, Date.now());
  saveState(stateFile, snapshot(rt));
  console.log(`initialised paper account with ${cap} IDR -> ${stateFile}`);
} else if (cmd === 'report') {
  const st = loadState(stateFile);
  if (!st) throw new Error(`no state at ${stateFile}`);
  for (const r of st.reports.slice(-10)) {
    console.log(`${r.asOf ?? '-'} ${r.skipped ? `SKIP(${r.skipped})` : `regime=${r.regime} macro=${r.macroOk} target=[${r.target.join(',')}]`} equity=${r.equityIdr} reserve=${r.reserveRatio} alloc=${r.cryptoAllocation} reconciled=${r.reconciled}`);
  }
} else if (cmd === 'dashboard') {
  const st = loadState(stateFile);
  if (!st) throw new Error(`no state at ${stateFile}`);
  const out = flag('out') ?? 'paper-dashboard.html';
  fs.writeFileSync(out, renderDashboard(st, Date.now()));
  console.log(`wrote ${out}`);
} else if (cmd === 'tick') {
  const url = dbUrl();
  if (!url) throw new Error('DATABASE_URL required (read-only access to md_* is enough)');
  const { reader, close } = createPgReader(url);
  try {
    const now = Date.now();
    const syms = (await reader.listSymbols('indodax')).filter(
      (s) => s.quote.toUpperCase() === 'IDR' && s.status === 'trading' && s.stepSize && s.minNotional && !STABLES.has(s.base.toLowerCase()),
    );
    const bars = new Map<string, Bar[]>();
    const liquidity = new Map<string, number>();
    for (const s of syms) {
      const c = await reader.getCandles('indodax', s.symbol, '1d', { from: now - 340 * DAY, to: now });
      const fin = c.filter((x) => x.openTime + DAY <= now); // finalized bars only
      if (fin.length < 150) continue;
      bars.set(s.symbol, fin.map((x) => ({ time: x.openTime, open: Number(x.open), high: Number(x.high), low: Number(x.low), close: Number(x.close) })));
      const tail = fin.slice(-30);
      liquidity.set(s.symbol, tail.reduce((a, x) => a + (x.quoteVolume != null ? Number(x.quoteVolume) : Number(x.close) * Number(x.volume)), 0) / tail.length);
    }
    const markets = new Map(syms.filter((s) => bars.has(s.symbol)).map((s) => [s.symbol, { stepSize: s.stepSize as string, minNotional: s.minNotional as string }]));
    const cfg = defaultConfig({ approved: new Set(markets.keys()), markets });
    console.log(`WARNING: fees buy ${LEGACY_FEES.buy} / sell ${LEGACY_FEES.sell} are legacy values, unverified against current Indodax docs.`);
    console.log(`universe: ${bars.size} IDR pairs with >=150 finalized daily bars`);
    const st = loadState(stateFile);
    if (!st) throw new Error(`no state at ${stateFile}; run init first`);
    const rt = newRuntime(cfg, Date.now, st);
    const report = await runTick(rt, cfg, { now, bars, liquidity, fetchBook });
    console.log(JSON.stringify(report, null, 1));
    if (has('dry')) console.log('--dry: state NOT saved');
    else saveState(stateFile, snapshot(rt));
  } finally {
    await close();
  }
} else {
  console.log('usage: paper init --capital=<IDR> | tick [--dry] | report | dashboard --out=file.html   (flags: --state=file --env=file --db-host=ip)');
}
