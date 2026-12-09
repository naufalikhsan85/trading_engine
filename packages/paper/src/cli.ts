import dotenv from 'dotenv';
import { createPgReader } from '@algo/strategy';
import type { Bar } from '@algo/strategy';
import type { OrderBook } from '@algo/executor';
import { defaultConfig, LEGACY_FEES } from './config.js';
import { runFlatten, runTick } from './loop.js';
import fs from 'node:fs';
import { readAck, readControl, writeAck } from './control.js';
import { renderDashboard } from './dashboard.js';
import { startServer } from './serve.js';
import { runMakerLab } from './maker/run.js';
import { buildHealth, buildMarket } from './panels.js';
import type { MakerReport } from './maker/run.js';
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


/** Pairs that are collected for monitoring but never traded (HART: ~7% spread, thin volume). */
const EXCLUDED = new Set((process.env.PAPER_EXCLUDE ?? 'hart_idr').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean));

async function loadMarket(now: number) {
  const url = dbUrl();
  if (!url) throw new Error('DATABASE_URL required (read-only access to md_* is enough)');
  const { reader, close } = createPgReader(url);
  try {
    const syms = (await reader.listSymbols('indodax')).filter(
      (s) => s.quote.toUpperCase() === 'IDR' && s.status === 'trading' && s.stepSize && s.minNotional && !STABLES.has(s.base.toLowerCase()) && !EXCLUDED.has(s.symbol),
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

async function tickOnce(file: string, dry: boolean, paused = false) {
  const now = Date.now();
  const { bars, liquidity, markets } = await loadMarket(now);
  const cfg = defaultConfig({ approved: new Set(markets.keys()), markets });
  console.log(`WARNING: fees buy ${LEGACY_FEES.buy} / sell ${LEGACY_FEES.sell} are legacy values, unverified against current Indodax docs.`);
  console.log(`universe: ${bars.size} IDR pairs with >=150 finalized daily bars`);
  const st = loadState(file);
  if (!st) throw new Error(`no state at ${file}; run init first`);
  const rt = newRuntime(cfg, Date.now, st);
  const report = await runTick(rt, cfg, { now, bars, liquidity, fetchBook, paused });
  if (!dry) saveState(file, snapshot(rt));
  const newest = Math.max(...[...bars.values()].map((b) => (b[b.length - 1] as Bar).time));
  return Object.assign(report, { _universe: bars.size, _newestBar: new Date(newest).toISOString().slice(0, 10), _market: buildMarket(bars, liquidity, report, 'btc_idr', now) });
}

/** Operator "close everything" for the paper account (see runFlatten). */
async function flattenOnce(file: string, requestId: string) {
  const now = Date.now();
  const { markets } = await loadMarket(now);
  const cfg = defaultConfig({ approved: new Set(markets.keys()), markets });
  const st = loadState(file);
  if (!st) throw new Error(`no state at ${file}`);
  const rt = newRuntime(cfg, Date.now, st);
  const report = await runFlatten(rt, cfg, { now, fetchBook }, requestId);
  saveState(file, snapshot(rt));
  return report;
}

let eventsFile: string | null = null;
const log = (o: Record<string, unknown>): void => {
  const line = JSON.stringify({ t: new Date().toISOString(), ...o });
  console.log(line);
  if (!eventsFile) return;
  try {
    fs.appendFileSync(eventsFile, line + '\n');
    // Keep the file tiny: once it passes ~200 KB keep only the newest 150 lines.
    if (fs.statSync(eventsFile).size > 200_000) fs.writeFileSync(eventsFile, fs.readFileSync(eventsFile, 'utf8').trim().split('\n').slice(-150).join('\n') + '\n');
  } catch {
    /* the event file is a convenience, never a reason to stop trading */
  }
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Container mode: wake every <=15 min (heartbeat for the healthcheck), and once per UTC day, shortly after
 * the daily candle closes (00:05 UTC), run one tick and refresh the dashboard HTML. Failed or skipped ticks
 * retry every 30 min. Paper only; the tick itself is idempotent per bar, so restarts are safe.
 */
/** Pairs whose book and trades the collector records (its focus list) are the ones the maker lab can replay. */
const LAB_PAIRS = (process.env.PAPER_LAB_PAIRS ?? 'btc_idr,eth_idr,strk_idr,bnb_idr,shib_idr,link_idr,pengu_idr,fartcoin_idr,hbar_idr,portal_idr,ena_idr,qnt_idr,sui_idr,near_idr')
  .split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);

async function runLab(dir: string, days = 7): Promise<MakerReport | null> {
  const url = dbUrl();
  if (!url) return null;
  try {
    const rep = await runMakerLab(url, Date.now(), days, LAB_PAIRS);
    fs.writeFileSync(`${dir}/maker-report.json`, JSON.stringify(rep));
    log({ event: 'maker_lab', verdict: rep.verdict, hours: rep.coverageHours, cycles: rep.total.cycles, netIdr: rep.total.netIdr });
    return rep;
  } catch (e) {
    log({ event: 'maker_lab_error', error: String((e as Error).message).slice(0, 300) });
    return null;
  }
}

async function daemon(): Promise<void> {
  const dir = flag('data') ?? process.env.PAPER_DATA_DIR ?? '/data';
  const ctl = process.env.PAPER_CTL_DIR ?? '/ctl';
  const file = `${dir}/paper-state.json`;
  eventsFile = `${dir}/events.log`;
  let nextTry = 0;
  let nextLab = 0;
  let nextHealth = 0;
  let last: Record<string, unknown> = { result: 'starting' };
  let extra: Record<string, unknown> = {};
  const beat = (): void => fs.writeFileSync(`${dir}/heartbeat.json`, JSON.stringify({ at: Date.now(), ...last, ...extra, lastAsOf: loadState(file)?.lastAsOf ?? null }));
  const publish = (): void => {
    const after = loadState(file);
    if (after) fs.writeFileSync(`${dir}/index.html`, renderDashboard(after, Date.now()));
  };
  const setAck = (patch: Partial<ReturnType<typeof readAck>>, kind: string, result: string): void =>
    writeAck(ctl, { ...readAck(ctl), ...patch, last: { at: Date.now(), kind, result } });
  const runScheduled = async (reason: string): Promise<void> => {
    const paused = readControl(ctl).paused;
    try {
      const r = await tickOnce(file, false, paused);
      publish();
      fs.writeFileSync(`${dir}/market.json`, JSON.stringify(r._market));
      last = { result: r.skipped ?? 'ok', asOf: r.asOf, equityIdr: r.equityIdr, reconciled: r.reconciled, warnings: r.warnings.length, paused };
      extra = { universe: r._universe, newestBar: r._newestBar };
      log({ event: 'tick', reason, ...last });
      nextTry = r.skipped ? Date.now() + 30 * 60_000 : 0;
    } catch (e) {
      last = { result: 'error', error: String((e as Error).message).slice(0, 300) };
      log({ event: 'tick_error', reason, ...last });
      nextTry = Date.now() + 30 * 60_000;
    }
  };
  log({ event: 'daemon_start', file, ctl, mode: 'PAPER' });
  for (;;) {
    const now = Date.now();
    const st = loadState(file);
    if (!st) {
      log({ event: 'no_state', hint: 'copy paper-state.json into the data dir or run init' });
      last = { result: 'no_state' };
      beat();
      await sleep(60_000);
      continue;
    }
    // Operator requests first (written by the dashboard, acknowledged here so the two never share a file).
    const c = readControl(ctl);
    const ack = readAck(ctl);
    if (c.flattenRequestId && c.flattenRequestId !== ack.handledFlatten) {
      try {
        const r = await flattenOnce(file, c.flattenRequestId);
        publish();
        setAck({ handledFlatten: c.flattenRequestId }, 'flatten', `${r.actions.filter((a) => a.action === 'sell').length} sell order(s)${r.warnings.length ? `, ${r.warnings.length} warning(s)` : ''}`);
        log({ event: 'flatten', actions: r.actions.length, warnings: r.warnings });
      } catch (e) {
        setAck({ handledFlatten: c.flattenRequestId }, 'flatten', `error: ${String((e as Error).message).slice(0, 120)}`);
        log({ event: 'flatten_error', error: String((e as Error).message).slice(0, 300) });
      }
    }
    if (c.tickRequestId && c.tickRequestId !== ack.handledTick) {
      await runScheduled('operator');
      setAck({ handledTick: c.tickRequestId }, 'tick', String(last.result));
    }
    const wantBar = Math.floor((now - 5 * 60_000) / DAY) * DAY - DAY; // last bar that is final and past the 5-minute grace
    if (loadState(file)?.lastAsOf !== wantBar && Date.now() >= nextTry) await runScheduled('schedule');
    if (Date.now() >= nextHealth) {
      nextHealth = Date.now() + 5 * 60_000;
      const url = dbUrl();
      if (url) {
        try {
          fs.writeFileSync(`${dir}/health.json`, JSON.stringify(await buildHealth(url, Date.now())));
        } catch (e) {
          log({ event: 'health_error', error: String((e as Error).message).slice(0, 200) });
        }
      }
      if (!fs.existsSync(`${dir}/market.json`)) {
        // First start on a host that already ran its daily tick: build the market view without trading.
        try {
          const r = await tickOnce(file, true, true);
          fs.writeFileSync(`${dir}/market.json`, JSON.stringify(r._market));
        } catch (e) {
          log({ event: 'market_error', error: String((e as Error).message).slice(0, 200) });
        }
      }
    }
    if (Date.now() >= nextLab) {
      nextLab = Date.now() + 6 * 3_600_000;
      await runLab(dir);
    }
    beat();
    await sleep(15_000);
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
  startServer({ dataDir: dir, ctlDir: process.env.PAPER_CTL_DIR ?? '/ctl', port, auth: { user: process.env.DASH_USER ?? '', passSha256: process.env.DASH_PASS_SHA256 ?? '' } });
  console.log(JSON.stringify({ t: new Date().toISOString(), event: 'dashboard_serving', port, auth: 'basic' }));
} else if (cmd === 'maker-sim') {
  const days = Number(flag('days') ?? 7);
  const url = dbUrl();
  if (!url) throw new Error('DATABASE_URL required');
  const rep = await runMakerLab(url, Date.now(), days, LAB_PAIRS);
  console.log(`window ${rep.windowDays}d, data coverage ${rep.coverageHours}h, round-trip maker fee ${rep.assumptions.roundTripFeePct}% (UNVERIFIED)`);
  for (const x of rep.pairs) {
    console.log(`${x.symbol.padEnd(14)} spread~${String(x.medianSpreadBps).padStart(6)}bps tick ${String(x.tick).padEnd(8)} snaps ${String(x.snapshots).padStart(6)} trades ${String(x.trades).padStart(6)} | bids ${String(x.bidsPosted).padStart(4)} fill ${(x.bidFillRate * 100).toFixed(0).padStart(3)}% cycles ${String(x.cycles).padStart(3)} (maker ${x.makerExits}, stop ${x.stops}, timeout ${x.timeouts}) win ${(x.winRate * 100).toFixed(0)}% net ${Math.round(x.netIdr)} open ${Math.round(x.openNetIdr)}`);
  }
  console.log(`TOTAL cycles ${rep.total.cycles} net ${rep.total.netIdr} IDR (+open ${rep.total.openNetIdr}) ~${rep.total.netPerDayIdr} IDR/day  verdict: ${rep.verdict}`);
  const out = flag('out');
  if (out) fs.writeFileSync(out, JSON.stringify(rep));
} else if (cmd === 'daemon') {
  await daemon();
} else {
  console.log('usage: paper init --capital=<IDR> | tick [--dry] | report | dashboard --out=file.html | serve (live dashboard, needs DASH_USER + DASH_PASS_SHA256) | maker-sim [--days=7] (replay passive-order study on recorded book/trades) | daemon (container: tick daily at 00:05 UTC)   (flags: --state=file --env=file --db-host=ip)');
}
