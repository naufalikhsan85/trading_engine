import dotenv from 'dotenv';
import { createPgReader } from '@algo/strategy';
import type { Bar } from '@algo/strategy';
import type { OrderBook } from '@algo/executor';
import { defaultConfig, LEGACY_FEES } from './config.js';
import { runTick } from './loop.js';
import fs from 'node:fs';
import { renderDashboard } from './dashboard.js';
import { startServer } from './serve.js';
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


async function loadMarket(now: number) {
  const url = dbUrl();
  if (!url) throw new Error('DATABASE_URL required (read-only access to md_* is enough)');
  const { reader, close } = createPgReader(url);
  try {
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
    // Drop pairs whose newest finalized bar is older than the freshest one: they are no longer collected (curated
    // universe) and a stale series must not take part in today's ranking.
    const newest = Math.max(...[...bars.values()].map((b) => (b[b.length - 1] as Bar).time));
    for (const [sym, b] of [...bars]) {
      if ((b[b.length - 1] as Bar).time < newest) {
        bars.delete(sym);
        liquidity.delete(sym);
      }
    }
    const markets = new Map(syms.filter((s) => bars.has(s.symbol)).map((s) => [s.symbol, { stepSize: s.stepSize as string, minNotional: s.minNotional as string }]));
    return { bars, liquidity, markets };
  } finally {
    await close();
  }
}

async function tickOnce(file: string, dry: boolean) {
  const now = Date.now();
  const { bars, liquidity, markets } = await loadMarket(now);
  const cfg = defaultConfig({ approved: new Set(markets.keys()), markets });
  console.log(`WARNING: fees buy ${LEGACY_FEES.buy} / sell ${LEGACY_FEES.sell} are legacy values, unverified against current Indodax docs.`);
  console.log(`universe: ${bars.size} IDR pairs with >=150 finalized daily bars`);
  const st = loadState(file);
  if (!st) throw new Error(`no state at ${file}; run init first`);
  const rt = newRuntime(cfg, Date.now, st);
  const report = await runTick(rt, cfg, { now, bars, liquidity, fetchBook });
  if (!dry) saveState(file, snapshot(rt));
  return report;
}

const log = (o: Record<string, unknown>): void => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Container mode: wake every <=15 min (heartbeat for the healthcheck), and once per UTC day, shortly after
 * the daily candle closes (00:05 UTC), run one tick and refresh the dashboard HTML. Failed or skipped ticks
 * retry every 30 min. Paper only; the tick itself is idempotent per bar, so restarts are safe.
 */
async function daemon(): Promise<void> {
  const dir = flag('data') ?? process.env.PAPER_DATA_DIR ?? '/data';
  const file = `${dir}/paper-state.json`;
  const beat = (extra: Record<string, unknown>): void => fs.writeFileSync(`${dir}/heartbeat.json`, JSON.stringify({ at: Date.now(), ...extra }));
  let nextTry = 0;
  let last: Record<string, unknown> = { result: 'starting' };
  log({ event: 'daemon_start', file, mode: 'PAPER' });
  for (;;) {
    const now = Date.now();
    const st = loadState(file);
    if (!st) {
      log({ event: 'no_state', hint: 'copy paper-state.json into the data dir or run init' });
      beat({ result: 'no_state' });
      await sleep(60_000);
      continue;
    }
    const wantBar = Math.floor((now - 5 * 60_000) / DAY) * DAY - DAY; // last bar that is final and past the 5-minute grace
    if (st.lastAsOf !== wantBar && now >= nextTry) {
      try {
        const r = await tickOnce(file, false);
        const after = loadState(file);
        fs.writeFileSync(`${dir}/index.html`, renderDashboard(after ?? st, Date.now()));
        last = { result: r.skipped ?? 'ok', asOf: r.asOf, equityIdr: r.equityIdr, reconciled: r.reconciled, warnings: r.warnings.length };
        log({ event: 'tick', ...last });
        nextTry = r.skipped ? Date.now() + 30 * 60_000 : 0;
      } catch (e) {
        last = { result: 'error', error: String((e as Error).message).slice(0, 300) };
        log({ event: 'tick_error', ...last });
        nextTry = Date.now() + 30 * 60_000;
      }
    }
    beat({ ...last, lastAsOf: loadState(file)?.lastAsOf ?? null });
    await sleep(15 * 60_000);
  }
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
  const r = await tickOnce(stateFile, has('dry'));
  console.log(JSON.stringify(r, null, 1));
  if (has('dry')) console.log('--dry: state NOT saved');
} else if (cmd === 'serve') {
  const dir = flag('data') ?? process.env.PAPER_DATA_DIR ?? '/data';
  const port = Number(process.env.PORT ?? 8080);
  startServer({ stateFile: `${dir}/paper-state.json`, port, auth: { user: process.env.DASH_USER ?? '', passSha256: process.env.DASH_PASS_SHA256 ?? '' } });
  console.log(JSON.stringify({ t: new Date().toISOString(), event: 'dashboard_serving', port, auth: 'basic' }));
} else if (cmd === 'daemon') {
  await daemon();
} else {
  console.log('usage: paper init --capital=<IDR> | tick [--dry] | report | dashboard --out=file.html | serve (live dashboard, needs DASH_USER + DASH_PASS_SHA256) | daemon (container: tick daily at 00:05 UTC)   (flags: --state=file --env=file --db-host=ip)');
}
