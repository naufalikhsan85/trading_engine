import dotenv from 'dotenv';
import { perpSymbolFor } from '@algo/contracts';
import { createPgReader, dayNumber } from '@algo/strategy';
import type { Bar, VoteBar, VoteParams } from '@algo/strategy';
import { IndodaxPrivateClient } from '@algo/executor';
import type { OrderBook } from '@algo/executor';
import { defaultConfig, LEGACY_FEES, voteConfig } from './config.js';
import { runFlatten, runTick } from './loop.js';
import { runVoteTick } from './voteLoop.js';
import { rollingDaily } from './bars4h.js';
import fs from 'node:fs';
import { readAck, readControl, writeAck } from './control.js';
import { renderDashboard } from './dashboard.js';
import { startServer } from './serve.js';
import { runMakerLab } from './maker/run.js';
import { buildHealth, buildMarket } from './panels.js';
import { buildVoteCharts } from './charts.js';
import { buildReality, writeReality } from './reality.js';
import { buildTrending, watchedPairs, writeTrending } from './trending.js';
import { readJson } from './panels.js';
import type { MakerReport } from './maker/run.js';
import { initCapital, loadState, newRuntime, saveState, snapshot } from './state.js';
import type { TickReport } from './state.js';
import { LIVE_FILE, liveCredsFromEnv, liveHoldMs, pricesFromDb, recordShadow, shadowLanesFromEnv, shadowOrders, syncAccount, writeSnapshot } from './live.js';
import type { Lane, LiveSnapshot } from './live.js';

/**
 * Usage:
 *   paper init --capital=10000000 [--state=paper-state.json]
 *   paper tick [--dry]            one daily decision (idempotent per bar); --dry does not save state
 *   paper report                  last tick + equity history
 * PAPER ONLY: reads market data (DB + public Indodax depth) and places no real orders. With INDODAX_API_KEY/SECRET
 * set, the daemon also READS the real account (live shadow mode, see live.ts); the client cannot send orders.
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
/**
 * The V2 lane's universe: the pairs the collector follows live. Since the collector also stores daily bars for the
 * whole market (for the vote lane), V2 must keep its own list or its universe would silently change.
 */
const V2_UNIVERSE = new Set((process.env.PAPER_V2_UNIVERSE ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean));

async function loadMarket(now: number) {
  const url = dbUrl();
  if (!url) throw new Error('DATABASE_URL required (read-only access to md_* is enough)');
  const { reader, close } = createPgReader(url);
  try {
    const syms = (await reader.listSymbols('indodax')).filter(
      (s) => s.quote.toUpperCase() === 'IDR' && s.status === 'trading' && s.stepSize && s.minNotional && !STABLES.has(s.base.toLowerCase()) && !EXCLUDED.has(s.symbol) && (V2_UNIVERSE.size === 0 || V2_UNIVERSE.has(s.symbol)),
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

/** Exchange rules of the pairs a tick submitted orders for (for the live shadow log). */
function rulesFor(report: TickReport, markets: ReadonlyMap<string, { stepSize: string; minNotional: string }>): Map<string, { stepSize: string; minNotional: string }> {
  return new Map(report.actions.filter((a) => markets.has(a.symbol)).map((a) => [a.symbol, markets.get(a.symbol)!]));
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
  return Object.assign(report, { _universe: bars.size, _newestBar: new Date(newest).toISOString().slice(0, 10), _market: buildMarket(bars, liquidity, report, 'btc_idr', now), _rules: rulesFor(report, markets) });
}

/** Binance spot quote volume and perp funding for the Indodax coins (crowding / attention filters of the vote lanes). */
async function loadBinanceSide(
  reader: ReturnType<typeof createPgReader>['reader'],
  funding: ReturnType<typeof createPgReader>['funding'],
  syms: readonly { symbol: string; base: string }[],
  now: number,
) {
    const binance = new Set((await reader.listSymbols('binance')).filter((s) => s.quote.toUpperCase() === 'USDT' && s.status === 'trading').map((s) => s.symbol));
    const quoteVolume = new Map<string, Map<number, number>>();
    for (const s of syms) {
      const b = `${s.base.toUpperCase()}USDT`;
      if (!binance.has(b)) continue;
      const c = await reader.getCandles('binance', b, '1d', { from: now - 100 * DAY, to: now });
      const m = new Map<number, number>();
      for (const x of c) if (x.openTime + DAY <= now && x.quoteVolume != null) m.set(dayNumber(x.openTime), Number(x.quoteVolume));
      if (m.size) quoteVolume.set(s.symbol, m);
    }
    const bySym = new Map<string, Map<number, number>>();
    for (const r of await funding(now - 20 * DAY, now)) {
      const m = bySym.get(r.symbol) ?? new Map<number, number>();
      m.set(dayNumber(r.ts), (m.get(dayNumber(r.ts)) ?? 0) + r.rate);
      bySym.set(r.symbol, m);
    }
    const perps = new Set(bySym.keys());
    const fundingMap = new Map<string, Map<number, number>>();
    for (const s of syms) {
      const perp = perpSymbolFor(s.base, perps);
      if (perp) fundingMap.set(s.symbol, bySym.get(perp)!);
    }
    return { quoteVolume, fundingMap };
}

/**
 * Market for the momentum-vote lane: daily bars of EVERY tradeable Indodax IDR pair (point-in-time universe),
 * Binance spot quote volume and perp funding for the same coins. `coverage` compares how many pairs already have
 * the decision bar with how many had the bar before it: the collector's daily pass takes ~15 minutes, and a
 * ranking over a half-written day would be wrong.
 */
const VOTE_MIN_PAIRS = Number(process.env.PAPER_VOTE_MIN_PAIRS ?? 150);
/** Always on the charts page (watched, never traded by the lane), e.g. HART: thin volume, ~7% spread. */
const CHART_WATCH = (process.env.PAPER_CHART_WATCH ?? 'hart_idr').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
async function loadVoteMarket(now: number) {
  const url = dbUrl();
  if (!url) throw new Error('DATABASE_URL required (read-only access to md_* is enough)');
  const { reader, funding, close } = createPgReader(url);
  try {
    const syms = (await reader.listSymbols('indodax')).filter(
      (s) => s.quote.toUpperCase() === 'IDR' && s.status === 'trading' && s.stepSize && s.minNotional && !STABLES.has(s.base.toLowerCase()) && !EXCLUDED.has(s.symbol),
    );
    const windowStart = Math.floor(now / DAY) * DAY - 340 * DAY;
    const load = async (sym: string): Promise<VoteBar[]> =>
      (await reader.getCandles('indodax', sym, '1d', { from: windowStart, to: now }))
        .filter((x) => x.openTime + DAY <= now && Number(x.close) > 0)
        .map((x) => ({ time: x.openTime, open: Number(x.open), high: Number(x.high), low: Number(x.low), close: Number(x.close), volume: Number(x.volume) }));
    const bars = new Map<string, VoteBar[]>();
    for (const s of syms) {
      const b = await load(s.symbol);
      if (b.length) bars.set(s.symbol, b);
    }
    // Pairs charted for the operator but never traded by the lane (not part of the ranking).
    const watch = new Map<string, VoteBar[]>();
    for (const sym of CHART_WATCH) {
      if (bars.has(sym)) continue;
      const b = await load(sym);
      if (b.length) watch.set(sym, b);
    }
    const bench = bars.get('btc_idr');
    const asOf = bench?.[bench.length - 1]?.time ?? NaN;
    let have = 0;
    let prev = 0;
    for (const b of bars.values()) {
      if (b[b.length - 1]!.time === asOf) have++;
      if (b.some((x) => x.time === asOf - DAY)) prev++;
    }
    // Breadth floor: before the collector's first whole-market pass only the ~25 live pairs exist, which would look "complete".
    const complete = prev >= VOTE_MIN_PAIRS && have >= 0.9 * prev;

    const { quoteVolume, fundingMap } = await loadBinanceSide(reader, funding, syms, now);
    const markets = new Map(syms.filter((s) => bars.has(s.symbol)).map((s) => [s.symbol, { stepSize: s.stepSize as string, minNotional: s.minNotional as string }]));
    return { bars, watch, windowStart, quoteVolume, funding: fundingMap, markets, complete, coverage: `${have}/${prev} pairs have the ${Number.isFinite(asOf) ? new Date(asOf).toISOString().slice(0, 10) : '?'} bar; binance volume ${quoteVolume.size}, funding ${fundingMap.size}` };
  } finally {
    await close();
  }
}

/** Entries wait for complete data; after this hour (UTC) the lane runs anyway with entries halted so exits still happen. */
const VOTE_FORCE_HOUR = Number(process.env.PAPER_VOTE_FORCE_HOUR ?? 6);

async function tickVote(file: string, dry: boolean, paused = false, lane: { params?: Partial<VoteParams>; strategyId?: string; charts?: boolean } = {}) {
  const now = Date.now();
  const m = await loadVoteMarket(now);
  const late = now - Math.floor(now / DAY) * DAY >= VOTE_FORCE_HOUR * 3_600_000;
  if (!m.complete && !late) return { skipped: 'wide_data_incomplete', coverage: m.coverage } as const;
  const cfg = voteConfig({ approved: new Set(m.markets.keys()), markets: m.markets });
  const st = loadState(file);
  if (!st) throw new Error(`no state at ${file}; run init first`);
  const rt = newRuntime(cfg, Date.now, st);
  const prevAsOf = rt.lastAsOf;
  const report = await runVoteTick(rt, cfg, lane.params ?? {}, {
    now,
    bars: m.bars,
    windowStart: m.windowStart,
    funding: m.funding,
    quoteVolume: m.quoteVolume,
    fetchBook,
    paused: paused || !m.complete,
    coverage: m.coverage,
    ...(lane.strategyId ? { strategyId: lane.strategyId } : {}),
  });
  if (!m.complete && !report.skipped) {
    // Exits-only pass: the bar is NOT marked as decided, so the full decision still runs once the data is complete.
    report.warnings.push(`data incomplete after ${VOTE_FORCE_HOUR}:00 UTC (${m.coverage}): entries halted, exits still run`);
    report.skipped = 'partial_data_exits_only';
    rt.lastAsOf = prevAsOf;
  }
  const after = snapshot(rt);
  if (!dry) saveState(file, after);
  // Chart data for the dashboard (candles, votes, regime, trailing stops), from the bars already in memory.
  if (lane.charts === false) return Object.assign(report, { _rules: rulesFor(report, m.markets) });
  return Object.assign(report, { _charts: buildVoteCharts(new Map([...m.bars, ...m.watch]), after, now, 120, 'btc_idr', CHART_WATCH), _rules: rulesFor(report, m.markets) });
}


/**
 * PAPER-ONLY 4-hour lane (research 2026-12-18, forward test): the SAME vote strategy, decided every 4 hours on
 * rolling 24h bars built from the collector's 4h candles of the most liquid pairs. It has its own simulated account
 * and state file and never touches the daily lane. Not wired to live shadow mode.
 */
/**
 * PAPER-ONLY dip lane (research 2026-12-21): the same daily vote strategy, but a coin is only bought when it is at
 * least 5% below its 60-day closing high (not chasing a coin that already ran). Own account and state file; it never
 * touches the other lanes and is not wired to live shadow mode.
 */
export const DIP_STRATEGY_ID = 'vote-dip-paper';
export const DIP_PULLBACK = 0.05;
const H4 = 4 * 3_600_000;
export const VOTE4H_STRATEGY_ID = 'vote4h-momentum-paper';
const VOTE4H_MIN_PAIRS = Number(process.env.PAPER_VOTE4H_MIN_PAIRS ?? 15);
async function loadVote4hMarket(now: number) {
  const url = dbUrl();
  if (!url) throw new Error('DATABASE_URL required (read-only access to md_* is enough)');
  const { reader, funding, close } = createPgReader(url);
  try {
    const end = Math.floor(now / H4) * H4; // the newest 4h boundary: the decision is taken at its close
    const syms = (await reader.listSymbols('indodax')).filter(
      (s) => s.quote.toUpperCase() === 'IDR' && s.status === 'trading' && s.stepSize && s.minNotional && !STABLES.has(s.base.toLowerCase()) && !EXCLUDED.has(s.symbol),
    );
    const bars = new Map<string, VoteBar[]>();
    let have = 0;
    let prev = 0;
    for (const s of syms) {
      const raw = (await reader.getCandles('indodax', s.symbol, '4h', { from: end - 345 * DAY, to: now }))
        .filter((x) => x.openTime + H4 <= end && Number(x.close) > 0)
        .map((x) => ({ time: x.openTime, open: Number(x.open), high: Number(x.high), low: Number(x.low), close: Number(x.close), volume: Number(x.volume) }));
      if (!raw.length) continue;
      if (raw[raw.length - 1]!.time === end - H4) have++;
      if (raw.some((x) => x.time === end - 2 * H4)) prev++;
      const d = rollingDaily(raw, end);
      if (d.length) bars.set(s.symbol, d);
    }
    const bench = bars.get('btc_idr');
    const complete = !!bench && bench[bench.length - 1]!.time === end - DAY && prev >= VOTE4H_MIN_PAIRS && have >= 0.9 * prev;
    const withBars = syms.filter((s) => bars.has(s.symbol));
    const { quoteVolume, fundingMap } = await loadBinanceSide(reader, funding, withBars, now);
    const markets = new Map(withBars.map((s) => [s.symbol, { stepSize: s.stepSize as string, minNotional: s.minNotional as string }]));
    return { bars, end, windowStart: end - DAY - 339 * DAY, quoteVolume, funding: fundingMap, markets, complete, coverage: `${have}/${prev} pairs have the ${new Date(end - H4).toISOString().slice(0, 16)}Z 4h bar; binance volume ${quoteVolume.size}, funding ${fundingMap.size}` };
  } finally {
    await close();
  }
}

async function tickVote4h(file: string, dry: boolean, paused = false) {
  const now = Date.now();
  const m = await loadVote4hMarket(now);
  const late = now - m.end >= 90 * 60_000;
  if (!m.complete && !late) return { skipped: 'wide_4h_incomplete', coverage: m.coverage } as const;
  const cfg = voteConfig({ approved: new Set(m.markets.keys()), markets: m.markets });
  const st = loadState(file);
  if (!st) throw new Error(`no state at ${file}; run init first`);
  const rt = newRuntime(cfg, Date.now, st);
  const prevAsOf = rt.lastAsOf;
  const report = await runVoteTick(rt, cfg, {}, {
    now,
    bars: m.bars,
    windowStart: m.windowStart,
    funding: m.funding,
    quoteVolume: m.quoteVolume,
    fetchBook,
    paused: paused || !m.complete,
    coverage: m.coverage,
    idStamp: new Date(m.end).toISOString().slice(0, 13),
    strategyId: VOTE4H_STRATEGY_ID,
  });
  if (!m.complete && !report.skipped) {
    report.warnings.push(`4h data incomplete after 90 minutes (${m.coverage}): entries halted, exits still run`);
    report.skipped = 'partial_data_exits_only';
    rt.lastAsOf = prevAsOf;
  }
  if (!dry) saveState(file, snapshot(rt));
  return report;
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

/** Flatten for the vote lane: exchange metadata only (its positions may be outside the V2 universe). */
async function flattenVote(file: string, requestId: string) {
  const url = dbUrl();
  if (!url) throw new Error('DATABASE_URL required');
  const { reader, close } = createPgReader(url);
  let markets: Map<string, { stepSize: string; minNotional: string }>;
  try {
    markets = new Map(
      (await reader.listSymbols('indodax'))
        .filter((s) => s.quote.toUpperCase() === 'IDR' && s.stepSize && s.minNotional)
        .map((s) => [s.symbol, { stepSize: s.stepSize as string, minNotional: s.minNotional as string }]),
    );
  } finally {
    await close();
  }
  const cfg = voteConfig({ approved: new Set(markets.keys()), markets });
  const st = loadState(file);
  if (!st) throw new Error(`no state at ${file}`);
  const rt = newRuntime(cfg, Date.now, st);
  const report = await runFlatten(rt, cfg, { now: Date.now(), fetchBook }, requestId);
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
  const voteFile = `${dir}/vote-state.json`;
  eventsFile = `${dir}/events.log`;
  const voteMinute = Number(process.env.PAPER_VOTE_MINUTE ?? 45);
  let nextVoteTry = 0;
  let lastVote: Record<string, unknown> = { result: 'starting' };
  if (!loadState(voteFile)) {
    // PAPER ONLY: the second lane starts with its own simulated capital, separate from the V2 account.
    const cap = process.env.PAPER_VOTE_CAPITAL ?? '10000000';
    const rt0 = newRuntime(defaultConfig({ approved: new Set(), markets: new Map() }), Date.now, null);
    initCapital(rt0, cap, Date.now());
    saveState(voteFile, snapshot(rt0));
  }
  const vote4hOn = process.env.PAPER_VOTE4H === 'true';
  const vote4hFile = `${dir}/vote4h-state.json`;
  const vote4hMinute = Number(process.env.PAPER_VOTE4H_MINUTE ?? 20);
  let nextVote4hTry = 0;
  let lastVote4h: Record<string, unknown> = { result: vote4hOn ? 'starting' : 'off' };
  if (vote4hOn && !loadState(vote4hFile)) {
    // PAPER ONLY: the 4-hour lane has its own simulated capital, separate from the other two accounts.
    const rt4 = newRuntime(defaultConfig({ approved: new Set(), markets: new Map() }), Date.now, null);
    initCapital(rt4, process.env.PAPER_VOTE4H_CAPITAL ?? '10000000', Date.now());
    saveState(vote4hFile, snapshot(rt4));
  }
  const dipOn = process.env.PAPER_DIP === 'true';
  const dipFile = `${dir}/dip-state.json`;
  const dipMinute = Number(process.env.PAPER_DIP_MINUTE ?? 55);
  let nextDipTry = 0;
  let lastDip: Record<string, unknown> = { result: dipOn ? 'starting' : 'off' };
  if (dipOn && !loadState(dipFile)) {
    // PAPER ONLY: the dip lane has its own simulated capital, separate from the other accounts.
    const rtD = newRuntime(defaultConfig({ approved: new Set(), markets: new Map() }), Date.now, null);
    initCapital(rtD, process.env.PAPER_DIP_CAPITAL ?? '10000000', Date.now());
    saveState(dipFile, snapshot(rtD));
  }
  let nextTry = 0;
  let nextLab = 0;
  let labRunning = false;
  let nextHealth = 0;
  let last: Record<string, unknown> = { result: 'starting' };
  let extra: Record<string, unknown> = {};
  // ---- live shadow mode (read-only): only when both key and secret are configured
  const creds = liveCredsFromEnv(process.env);
  const liveClient = creds ? new IndodaxPrivateClient(creds) : null;
  const shadowLanes = shadowLanesFromEnv(process.env);
  let liveSnap: LiveSnapshot | null = null;
  try {
    liveSnap = JSON.parse(fs.readFileSync(`${dir}/${LIVE_FILE}`, 'utf8')) as LiveSnapshot;
  } catch {
    liveSnap = null;
  }
  if (!liveClient && liveSnap) {
    // Key removed: drop the old snapshot so the dashboard does not show stale balances as current.
    fs.rmSync(`${dir}/${LIVE_FILE}`, { force: true });
    liveSnap = null;
  }
  let nextLive = 0;
  let nextTrending = 0;
  let nextReality = 0;
  /** No reads before this time: Infinity after a rejected key (until restart), an hour after a block. */
  let liveHoldUntil = 0;
  const liveSync = async (): Promise<void> => {
    if (!liveClient || Date.now() < liveHoldUntil) return;
    const url = dbUrl();
    const wasOk = liveSnap?.ok;
    liveSnap = await syncAccount(liveClient, (a) => (url ? pricesFromDb(url, a, Date.now()) : Promise.resolve(new Map())), Date.now, liveSnap, shadowLanes);
    const hold = liveHoldMs(liveSnap);
    liveHoldUntil = hold === Infinity ? Infinity : hold > 0 ? Date.now() + hold : 0;
    liveSnap = { ...liveSnap, stopped: hold === Infinity, retryAt: hold > 0 && hold !== Infinity ? liveHoldUntil : null };
    writeSnapshot(dir, liveSnap);
    if (hold === Infinity) log({ event: 'live_stopped', error: liveSnap.error?.code ?? null, hint: 'fix INDODAX_API_KEY/SECRET in .env, then docker compose up -d paper' });
    if (!liveSnap.ok || wasOk !== true) log({ event: 'live_sync', ok: liveSnap.ok, error: liveSnap.error?.code ?? null, equityIdr: liveSnap.equityIdr, openOrders: liveSnap.openOrders.length });
  };
  const shadow = async (lane: Lane, r: TickReport & { _rules?: Map<string, { stepSize: string; minNotional: string }> }): Promise<void> => {
    if (!liveClient || !shadowLanes.includes(lane) || !r.actions.some((a) => a.action === 'buy' || a.action === 'sell')) return;
    try {
      await liveSync();
      if (!liveSnap) return;
      const orders = shadowOrders(r, lane, r._rules ?? new Map(), liveSnap, Date.now(), LEGACY_FEES.buy);
      liveSnap = recordShadow(dir, liveSnap!, orders);
      writeSnapshot(dir, liveSnap);
      log({ event: 'shadow_orders', lane, orders: orders.map((o) => `${o.side} ${o.symbol} ${o.realQty} @ ${o.limitPrice}: ${o.verdict}`) });
    } catch (e) {
      log({ event: 'shadow_error', lane, error: String((e as Error).message).slice(0, 200) });
    }
  };
  const beat = (): void =>
    fs.writeFileSync(
      `${dir}/heartbeat.json`,
      JSON.stringify({
        at: Date.now(),
        ...last,
        ...extra,
        lastAsOf: loadState(file)?.lastAsOf ?? null,
        vote: { ...lastVote, lastAsOf: loadState(voteFile)?.lastAsOf ?? null },
        vote4h: { ...lastVote4h, lastAsOf: vote4hOn ? (loadState(vote4hFile)?.lastAsOf ?? null) : null },
        dip: { ...lastDip, lastAsOf: dipOn ? (loadState(dipFile)?.lastAsOf ?? null) : null },
        live: liveClient ? { mode: 'shadow', ok: liveSnap?.ok ?? null, at: liveSnap?.at ?? null, error: liveSnap?.error?.code ?? null } : { mode: 'off' },
      }),
    );
  const publish = (): void => {
    const after = loadState(file);
    if (after) fs.writeFileSync(`${dir}/index.html`, renderDashboard(after, Date.now()));
  };
  const writeCharts = (c: unknown): void => {
    try {
      fs.writeFileSync(`${dir}/vote-charts.json`, JSON.stringify(c));
    } catch (e) {
      log({ event: 'charts_error', error: String((e as Error).message).slice(0, 200) });
    }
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
      await shadow('v2', r);
      nextTry = r.skipped ? Date.now() + 30 * 60_000 : 0;
    } catch (e) {
      last = { result: 'error', error: String((e as Error).message).slice(0, 300) };
      log({ event: 'tick_error', reason, ...last });
      nextTry = Date.now() + 30 * 60_000;
    }
  };
  const runVote = async (reason: string): Promise<void> => {
    const paused = readControl(ctl).paused;
    try {
      const r = await tickVote(voteFile, false, paused);
      if ('_charts' in r) writeCharts(r._charts);
      if ('positions' in r) {
        lastVote = { result: r.skipped ?? 'ok', asOf: r.asOf, equityIdr: r.equityIdr, reconciled: r.reconciled, warnings: r.warnings.length, paused, coverage: r.vote?.coverage };
        nextVoteTry = r.skipped ? Date.now() + 30 * 60_000 : 0;
        await shadow('vote', r);
      } else {
        lastVote = { result: r.skipped, coverage: r.coverage };
        nextVoteTry = Date.now() + 30 * 60_000;
      }
      log({ event: 'vote_tick', reason, ...lastVote });
    } catch (e) {
      lastVote = { result: 'error', error: String((e as Error).message).slice(0, 300) };
      log({ event: 'vote_tick_error', reason, ...lastVote });
      nextVoteTry = Date.now() + 30 * 60_000;
    }
  };
  const runDip = async (reason: string): Promise<void> => {
    try {
      const r = await tickVote(dipFile, false, readControl(ctl).paused, { params: { pullbackMin: DIP_PULLBACK }, strategyId: DIP_STRATEGY_ID, charts: false });
      if ('positions' in r) {
        lastDip = { result: r.skipped ?? 'ok', asOf: r.asOf, equityIdr: r.equityIdr, reconciled: r.reconciled, warnings: r.warnings.length, coverage: r.vote?.coverage };
        nextDipTry = r.skipped ? Date.now() + 30 * 60_000 : 0;
      } else {
        lastDip = { result: r.skipped, coverage: r.coverage };
        nextDipTry = Date.now() + 30 * 60_000;
      }
      log({ event: 'dip_tick', reason, ...lastDip });
    } catch (e) {
      lastDip = { result: 'error', error: String((e as Error).message).slice(0, 300) };
      log({ event: 'dip_tick_error', reason, ...lastDip });
      nextDipTry = Date.now() + 30 * 60_000;
    }
  };
  const runVote4h = async (reason: string): Promise<void> => {
    try {
      const r = await tickVote4h(vote4hFile, false, readControl(ctl).paused);
      if ('positions' in r) {
        lastVote4h = { result: r.skipped ?? 'ok', asOf: r.asOf, equityIdr: r.equityIdr, reconciled: r.reconciled, warnings: r.warnings.length, coverage: r.vote?.coverage };
        nextVote4hTry = r.skipped ? Date.now() + 20 * 60_000 : 0;
      } else {
        lastVote4h = { result: r.skipped, coverage: r.coverage };
        nextVote4hTry = Date.now() + 20 * 60_000;
      }
      log({ event: 'vote4h_tick', reason, ...lastVote4h });
    } catch (e) {
      lastVote4h = { result: 'error', error: String((e as Error).message).slice(0, 300) };
      log({ event: 'vote4h_tick_error', reason, ...lastVote4h });
      nextVote4hTry = Date.now() + 20 * 60_000;
    }
  };
  log({ event: 'daemon_start', file, voteFile, ctl, mode: 'PAPER', live: liveClient ? `shadow (${shadowLanes.join(',')})` : 'off' });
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
        let voteNote = '';
        try {
          const rv = await flattenVote(voteFile, c.flattenRequestId);
          voteNote = `; vote lane ${rv.actions.filter((a) => a.action === 'sell').length} sell order(s)`;
          log({ event: 'flatten_vote', actions: rv.actions.length, warnings: rv.warnings });
        } catch (e) {
          voteNote = `; vote lane error: ${String((e as Error).message).slice(0, 80)}`;
          log({ event: 'flatten_vote_error', error: String((e as Error).message).slice(0, 300) });
        }
        setAck({ handledFlatten: c.flattenRequestId }, 'flatten', `V2 ${r.actions.filter((a) => a.action === 'sell').length} sell order(s)${r.warnings.length ? `, ${r.warnings.length} warning(s)` : ''}${voteNote}`);
        log({ event: 'flatten', actions: r.actions.length, warnings: r.warnings });
      } catch (e) {
        setAck({ handledFlatten: c.flattenRequestId }, 'flatten', `error: ${String((e as Error).message).slice(0, 120)}`);
        log({ event: 'flatten_error', error: String((e as Error).message).slice(0, 300) });
      }
    }
    if (c.tickRequestId && c.tickRequestId !== ack.handledTick) {
      await runScheduled('operator');
      await runVote('operator');
      setAck({ handledTick: c.tickRequestId }, 'tick', `V2 ${String(last.result)}; vote ${String(lastVote.result)}`);
    }
    const wantBar = Math.floor((now - 5 * 60_000) / DAY) * DAY - DAY; // last bar that is final and past the 5-minute grace
    if (loadState(file)?.lastAsOf !== wantBar && Date.now() >= nextTry) await runScheduled('schedule');
    // The vote lane waits for the collector's whole-market daily pass (starts 00:10 UTC, ~15 minutes).
    const tNow = Date.now();
    const voteBar = tNow - Math.floor(tNow / DAY) * DAY >= voteMinute * 60_000 ? Math.floor(tNow / DAY) * DAY - DAY : Math.floor(tNow / DAY) * DAY - 2 * DAY;
    if (loadState(voteFile)?.lastAsOf !== voteBar && tNow >= nextVoteTry) await runVote('schedule');
    if (dipOn) {
      const dipBar = tNow - Math.floor(tNow / DAY) * DAY >= dipMinute * 60_000 ? Math.floor(tNow / DAY) * DAY - DAY : Math.floor(tNow / DAY) * DAY - 2 * DAY;
      if (loadState(dipFile)?.lastAsOf !== dipBar && tNow >= nextDipTry) await runDip('schedule');
    }
    if (vote4hOn) {
      // Decides once per 4h bar: the label of the newest rolling bar is (slot end - 1 day), after the collector's 4h pass.
      const end4 = Math.floor(tNow / H4) * H4;
      if (tNow - end4 >= vote4hMinute * 60_000 && loadState(vote4hFile)?.lastAsOf !== end4 - DAY && tNow >= nextVote4hTry) await runVote4h('schedule');
    }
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
      if (!fs.existsSync(`${dir}/vote-charts.json`)) {
        // First start after an upgrade: chart data without deciding anything (dry, paused).
        try {
          const r = await tickVote(voteFile, true, true);
          if ('_charts' in r) writeCharts(r._charts);
        } catch (e) {
          log({ event: 'charts_error', error: String((e as Error).message).slice(0, 200) });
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
    if (liveClient && Date.now() >= nextLive) {
      nextLive = Date.now() + 5 * 60_000;
      try {
        await liveSync();
      } catch (e) {
        log({ event: 'live_sync_error', error: String((e as Error).message).slice(0, 200) });
      }
    }
    if (Date.now() >= nextTrending) {
      nextTrending = Date.now() + 30 * 60_000;
      const url = dbUrl();
      if (url) {
        try {
          writeTrending(dir, await buildTrending(url, Date.now(), watchedPairs(readJson(`${dir}/vote-charts.json`))));
        } catch (e) {
          log({ event: 'trending_error', error: String((e as Error).message).slice(0, 200) });
        }
      }
    }
    if (Date.now() >= nextReality) {
      nextReality = Date.now() + 60 * 60_000;
      const url = dbUrl();
      if (url) {
        try {
          writeReality(dir, await buildReality(url, Date.now()));
        } catch (e) {
          log({ event: 'reality_error', error: String((e as Error).message).slice(0, 200) });
        }
      }
    }
    if (Date.now() >= nextLab && !labRunning) {
      // The maker study reads a week of order books and takes ~30 minutes: in the background, so it never holds up
      // the daily lanes, the 4-hour lane or the heartbeat (runLab handles its own errors).
      nextLab = Date.now() + 6 * 3_600_000;
      labRunning = true;
      void runLab(dir).finally(() => {
        labRunning = false;
      });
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
} else if (cmd === 'dip-tick') {
  const r = await tickVote(flag('state') ?? 'dip-state.json', has('dry'), has('paused'), { params: { pullbackMin: DIP_PULLBACK }, strategyId: DIP_STRATEGY_ID, charts: false });
  console.log(JSON.stringify(r, null, 1));
} else if (cmd === 'vote4h-tick') {
  const r = await tickVote4h(flag('state') ?? 'vote4h-state.json', has('dry'), has('paused'));
  console.log(JSON.stringify(r, null, 2));
} else if (cmd === 'vote-tick') {
  const r = await tickVote(flag('state') ?? 'vote-state.json', has('dry'), has('paused'));
  const { _charts, ...shown } = r as typeof r & { _charts?: unknown };
  console.log(JSON.stringify(shown, null, 1));
  const out = flag('charts');
  if (out && _charts) fs.writeFileSync(out, JSON.stringify(_charts));
  if (has('dry')) console.log('--dry: state NOT saved');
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
} else if (cmd === 'live-check') {
  // One read of the real account (shadow mode): balances, open orders, clock drift. Never prints secrets.
  const creds = liveCredsFromEnv(process.env);
  const url = dbUrl();
  const snap = !creds
    ? null
    : await syncAccount(new IndodaxPrivateClient(creds), (a) => (url ? pricesFromDb(url, a, Date.now()) : Promise.resolve(new Map())), Date.now, null, shadowLanesFromEnv(process.env));
  if (!snap) {
    console.log('live shadow mode is off: INDODAX_API_KEY and INDODAX_API_SECRET are not set for the paper service');
    process.exitCode = 1;
  } else if (!snap.ok) {
    console.log(`NOT CONNECTED: ${snap.error?.code}: ${snap.error?.message}`);
    process.exitCode = 1;
  } else {
    console.log(`connected (read-only). clock drift ${snap.clockDriftMs} ms; key flags ${JSON.stringify(snap.keyFlags)}`);
    console.log(`IDR free ${snap.idr?.free} hold ${snap.idr?.hold}; coins ${snap.assets.length}${snap.unpriced.length ? ` (no IDR price: ${snap.unpriced.join(', ')})` : ''}; equity ~${snap.equityIdr} IDR`);
    for (const a of snap.assets) console.log(`  ${a.asset.padEnd(10)} free ${a.free} hold ${a.hold} value ${a.valueIdr ?? '?'} IDR`);
    console.log(`open orders: ${snap.openOrders.length}`);
    for (const o of snap.openOrders) console.log(`  ${o.pair} ${o.side} ${o.remain}/${o.amount} ${o.unit} @ ${o.price} (${o.clientOrderId ?? 'no client id'})`);
  }
} else if (cmd === 'daemon') {
  await daemon();
} else {
  console.log('usage: paper init --capital=<IDR> | tick [--dry] | report | dashboard --out=file.html | serve (live dashboard, needs DASH_USER + DASH_PASS_SHA256) | maker-sim [--days=7] (replay passive-order study on recorded book/trades) | vote-tick [--dry] [--paused] [--state=vote-state.json] (momentum-vote lane) | live-check (read the real Indodax account once; needs INDODAX_API_KEY/SECRET; read-only) | daemon (container: V2 at 00:05 UTC, vote lane from 00:45 UTC)   (flags: --state=file --env=file --db-host=ip)');
}
