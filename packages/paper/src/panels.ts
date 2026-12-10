import fs from 'node:fs';
import pg from 'pg';
import { adxSeries, emaSeries, regimeSeries, smaSeries } from '@algo/strategy';
import type { Bar } from '@algo/strategy';
import type { MakerReport } from './maker/run.js';
import type { PaperState, TickReport } from './state.js';

/** Data behind the extra dashboard panels. Everything here is small, written by the daemon, read by the dashboard. */
export interface MarketRow {
  symbol: string;
  close: number;
  chg1d: number | null;
  mom12: number | null;
  rs: number | null;
  aboveEma: boolean;
  liqRank: number;
  status: 'held' | 'target' | 'eligible' | 'filtered';
}

export interface MarketSnapshot {
  at: number;
  asOf: string | null;
  btc: { close: number; sma50: number | null; sma100: number | null; adx: number | null; regime: string | null; macroOk: boolean } | null;
  rows: MarketRow[];
}

const last = <T>(a: readonly T[]): T | undefined => a[a.length - 1];

/** Per-pair view of what the strategy sees at the last finalized daily bar (pure; mirrors the strategy's inputs). */
export function buildMarket(
  bars: ReadonlyMap<string, readonly Bar[]>,
  liquidity: ReadonlyMap<string, number>,
  report: Pick<TickReport, 'asOf' | 'target' | 'ranked' | 'positions'> | null,
  benchmark = 'btc_idr',
  now = Date.now(),
): MarketSnapshot {
  const bench = bars.get(benchmark);
  let btc: MarketSnapshot['btc'] = null;
  let benchMom12: number | null = null;
  if (bench && bench.length > 100) {
    const closes = bench.map((b) => b.close);
    const i = bench.length - 1;
    const s100 = smaSeries(closes, 100)[i] ?? null;
    const c = (bench[i] as Bar).close;
    btc = {
      close: c,
      sma50: smaSeries(closes, 50)[i] ?? null,
      sma100: s100,
      adx: adxSeries(bench, 14)[i]?.adx ?? null,
      regime: regimeSeries(bench)[i] ?? null,
      macroOk: s100 !== null && c > s100,
    };
    const p = (bench[i - 12] as Bar).close;
    benchMom12 = p > 0 ? (c - p) / p : null;
  }
  const rankedSet = new Set((report?.ranked ?? []).map((r) => r.symbol));
  const targetSet = new Set(report?.target ?? []);
  const held = new Set((report?.positions ?? []).map((p) => p.symbol));
  const liqOrder = [...liquidity.entries()].sort((a, b) => b[1] - a[1]).map(([s]) => s);
  const rows: MarketRow[] = [];
  for (const [symbol, b] of bars) {
    if (b.length < 14) continue;
    const i = b.length - 1;
    const c = (b[i] as Bar).close;
    const prev = (b[i - 1] as Bar).close;
    const p12 = (b[i - 12] as Bar).close;
    const mom = p12 > 0 ? (c - p12) / p12 : null;
    const ema = emaSeries(b.map((x) => x.close), 50)[i] ?? null;
    const rs = mom !== null && benchMom12 !== null ? mom - benchMom12 : null;
    const status: MarketRow['status'] = held.has(symbol) ? 'held' : targetSet.has(symbol) ? 'target' : rankedSet.has(symbol) ? 'eligible' : 'filtered';
    rows.push({ symbol, close: c, chg1d: prev > 0 ? (c - prev) / prev : null, mom12: mom, rs, aboveEma: ema !== null && c > ema, liqRank: liqOrder.indexOf(symbol) + 1, status });
  }
  const order = { held: 0, target: 1, eligible: 2, filtered: 3 } as const;
  rows.sort((a, b) => order[a.status] - order[b.status] || (b.rs ?? -9) - (a.rs ?? -9));
  return { at: now, asOf: report?.asOf ?? null, btc, rows };
}

export interface HealthSnapshot {
  at: number;
  /** Newest hourly candle age per pair, in minutes. */
  pairs: { symbol: string; candleAgeMin: number | null; tickerAgeSec: number | null }[];
  /** Rows written in the last hour per table. */
  perHour: { tickers: number; trades: number; books: number; candles: number };
  dbBytes: number;
  tables: { name: string; bytes: number }[];
}

export async function buildHealth(dbUrl: string, now: number): Promise<HealthSnapshot> {
  const pool = new pg.Pool({ connectionString: dbUrl, max: 1, options: '-c default_transaction_read_only=on' });
  try {
    const ago = now - 3_600_000;
    const candles = await pool.query<{ symbol: string; t: string }>(`select symbol, max(open_time)::text t from md_candles where exchange='indodax' and interval='1h' group by 1 order by 1`);
    const tick = await pool.query<{ symbol: string; t: string }>(`select symbol, max(ts)::text t from md_tickers where exchange='indodax' and ts > $1 group by 1`, [now - 6 * 3_600_000]);
    const tickMap = new Map(tick.rows.map((r) => [r.symbol, Number(r.t)]));
    const cnt = async (table: string, col: string): Promise<number> => Number((await pool.query<{ n: string }>(`select count(*)::text n from ${table} where ${col} > $1`, [ago])).rows[0]?.n ?? 0);
    const sizes = await pool.query<{ name: string; bytes: string }>(`select relname name, pg_total_relation_size(c.oid)::text bytes from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' order by pg_total_relation_size(c.oid) desc limit 6`);
    const db = await pool.query<{ b: string }>('select pg_database_size(current_database())::text b');
    return {
      at: now,
      pairs: candles.rows.map((r) => ({ symbol: r.symbol, candleAgeMin: Math.round((now - Number(r.t)) / 60_000), tickerAgeSec: tickMap.has(r.symbol) ? Math.round((now - (tickMap.get(r.symbol) as number)) / 1000) : null })),
      perHour: { tickers: await cnt('md_tickers', 'ts'), trades: await cnt('md_trades', 'ts'), books: await cnt('md_orderbook_snapshots', 'ts'), candles: await cnt('md_candles', 'open_time') },
      dbBytes: Number(db.rows[0]?.b ?? 0),
      tables: sizes.rows.map((r) => ({ name: r.name, bytes: Number(r.bytes) })),
    };
  } finally {
    await pool.end();
  }
}

export interface Fill {
  at: number;
  symbol: string;
  side: 'buy' | 'sell';
  qty: number;
  price: number;
  feeIdr: number;
  /** Realized PnL of this sell vs the average cost (0 for buys). */
  pnlIdr: number;
}

/** Fills and realized PnL from the ledger events (average-cost method; fees included). */
export function buildFills(st: PaperState): { fills: Fill[]; feesIdr: number; realizedIdr: number } {
  const evs = st.ledgerEvents as { at: number; type: string; symbol?: string; qty?: string; price?: string; feeIdr?: string }[];
  const pos = new Map<string, { qty: number; cost: number }>();
  const fills: Fill[] = [];
  let fees = 0;
  let realized = 0;
  for (const e of evs) {
    if ((e.type !== 'buy_fill' && e.type !== 'sell_fill') || !e.symbol) continue;
    const qty = Number(e.qty);
    const price = Number(e.price);
    const fee = Number(e.feeIdr ?? 0);
    fees += fee;
    const p = pos.get(e.symbol) ?? { qty: 0, cost: 0 };
    let pnl = 0;
    if (e.type === 'buy_fill') {
      p.qty += qty;
      p.cost += qty * price + fee;
    } else {
      const avg = p.qty > 0 ? p.cost / p.qty : 0;
      pnl = qty * price - fee - qty * avg;
      p.cost -= qty * avg;
      p.qty -= qty;
      realized += pnl;
    }
    pos.set(e.symbol, p);
    fills.push({ at: e.at, symbol: e.symbol, side: e.type === 'buy_fill' ? 'buy' : 'sell', qty, price, feeIdr: fee, pnlIdr: pnl });
  }
  return { fills, feesIdr: fees, realizedIdr: realized };
}

export function fillsCsv(st: PaperState): string {
  const { fills } = buildFills(st);
  const head = 'time_utc,symbol,side,qty,price,fee_idr,realized_pnl_idr';
  return [head, ...fills.map((f) => [new Date(f.at).toISOString(), f.symbol, f.side, f.qty, f.price, f.feeIdr.toFixed(2), f.pnlIdr.toFixed(2)].join(','))].join('\n') + '\n';
}

/** Last lines of the daemon's event file (kept short by the daemon). */
export function readEvents(dir: string, max = 40): string[] {
  try {
    return fs.readFileSync(`${dir}/events.log`, 'utf8').trim().split('\n').slice(-max);
  } catch {
    return [];
  }
}

export function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- rendering

const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
const idr = (v: number): string => `${v < 0 ? '-' : ''}Rp${Math.abs(Math.round(v)).toLocaleString('id-ID')}`;
const pc = (v: number | null, d = 1): string => (v === null ? '–' : `${v >= 0 ? '+' : ''}${(v * 100).toFixed(d)}%`);
const cls = (v: number | null): string => (v === null ? '' : v >= 0 ? 'up' : 'down');
const num = (v: number | null, d = 0): string => (v === null ? '–' : v.toLocaleString('id-ID', { maximumFractionDigits: d }));
const pill = (t: string, k: 'good' | 'bad' | 'warn' | 'neutral'): string => `<span class="pill ${k}">${esc(t)}</span>`;
const mb = (b: number): string => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${(b / 1e6).toFixed(1)} MB`);

export function renderMarket(m: MarketSnapshot | null): string {
  if (!m) return '<section class="card"><h2>Market &amp; universe</h2><p class="muted">No snapshot yet. It is written after the next daily decision.</p></section>';
  const b = m.btc;
  const regime = b
    ? `<div class="chips">${pill(`BTC regime ${b.regime ?? 'n/a'}`, b.regime === 'BULL' ? 'good' : 'warn')}${pill(b.macroOk ? 'macro guard ON (above SMA100)' : 'macro guard OFF (below SMA100)', b.macroOk ? 'good' : 'bad')}${pill(`ADX ${num(b.adx, 1)}`, 'neutral')}</div>
       <p class="hint">BTC ${idr(b.close)} · SMA50 ${b.sma50 === null ? '–' : idr(b.sma50)} · SMA100 ${b.sma100 === null ? '–' : idr(b.sma100)}. The strategy only holds assets while the regime is BULL and BTC is above SMA100; otherwise everything stays in cash.</p>`
    : '<p class="muted">BTC benchmark unavailable.</p>';
  const label = { held: 'held', target: 'to buy', eligible: 'eligible', filtered: 'filtered out' } as const;
  const kind = { held: 'good', target: 'good', eligible: 'neutral', filtered: 'neutral' } as const;
  const rows = m.rows
    .map(
      (r) =>
        `<tr><td>${esc(r.symbol.replace('_idr', '').toUpperCase())}</td><td class="n">${num(r.close, r.close < 10 ? 4 : 0)}</td><td class="n ${cls(r.chg1d)}">${pc(r.chg1d)}</td><td class="n ${cls(r.mom12)}">${pc(r.mom12)}</td><td class="n ${cls(r.rs)}">${pc(r.rs)}</td><td>${r.aboveEma ? '✓' : '–'}</td><td class="n">${r.liqRank || '–'}</td><td>${pill(label[r.status], kind[r.status])}</td></tr>`,
    )
    .join('');
  return `<section class="card"><h2>Market &amp; universe <span class="tag">bar ${esc(m.asOf ?? '–')}</span></h2>${regime}
<div class="scroll"><table><thead><tr><th>Pair</th><th class="n">Close (IDR)</th><th class="n">1d</th><th class="n">12d</th><th class="n">vs BTC</th><th>&gt;EMA50</th><th class="n">Liq rank</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="hint">A pair is bought only if it is in the top 10 by liquidity, rising over 12 days, above its EMA50 and stronger than BTC; the top 3 by strength are chosen.</p></section>`;
}

export function renderHealth(h: HealthSnapshot | null, hb: { at?: number } | null, now: number): string {
  if (!h) return '<section class="card"><h2>Data health</h2><p class="muted">No health snapshot yet (written every 5 minutes).</p></section>';
  const stale = h.pairs.filter((p) => p.candleAgeMin === null || p.candleAgeMin > 150);
  const noTick = h.pairs.filter((p) => p.tickerAgeSec === null || p.tickerAgeSec > 300);
  const overall = stale.length === 0 && noTick.length === 0 && h.perHour.tickers > 0 ? pill('collector healthy', 'good') : pill(`${stale.length + noTick.length} pair(s) need attention`, 'warn');
  const rows = h.pairs
    .map((p) => {
      const bad = p.candleAgeMin === null || p.candleAgeMin > 150 || p.tickerAgeSec === null || p.tickerAgeSec > 300;
      return `<tr><td>${esc(p.symbol.replace('_idr', '').toUpperCase())}</td><td class="n">${p.candleAgeMin === null ? '–' : `${p.candleAgeMin} min`}</td><td class="n">${p.tickerAgeSec === null ? '–' : `${p.tickerAgeSec}s`}</td><td>${bad ? pill('stale', 'warn') : pill('ok', 'good')}</td></tr>`;
    })
    .join('');
  const tbl = h.tables.map((t) => `<li>${esc(t.name)}: ${mb(t.bytes)}</li>`).join('');
  return `<section class="card"><h2>Data health ${overall}</h2>
<dl class="kv"><dt>Rows in the last hour</dt><dd>${num(h.perHour.tickers)} tickers · ${num(h.perHour.trades)} trades · ${num(h.perHour.books)} book snapshots · ${num(h.perHour.candles)} candle writes</dd>
<dt>Database size</dt><dd>${mb(h.dbBytes)}</dd><dt>Snapshot age</dt><dd>${Math.max(0, Math.round((now - h.at) / 60_000))} min ${hb?.at ? '' : '(daemon heartbeat missing)'}</dd></dl>
<details><summary>Per pair freshness (${h.pairs.length})</summary><div class="scroll"><table><thead><tr><th>Pair</th><th class="n">Newest 1h candle</th><th class="n">Newest ticker</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></details>
<details><summary>Largest tables</summary><ul class="hist">${tbl}</ul></details></section>`;
}

export function renderHistory(st: PaperState, csvHref = '/export/fills.csv'): string {
  const { fills, feesIdr, realizedIdr } = buildFills(st);
  const decided = st.reports.filter((r) => !r.skipped);
  let peak = 0;
  const days = decided.map((r, i) => {
    const eq = Number(r.equityIdr);
    peak = Math.max(peak, eq);
    const prev = i > 0 ? Number((decided[i - 1] as TickReport).equityIdr) : eq;
    return { asOf: r.asOf ?? '–', eq, chg: prev > 0 ? (eq - prev) / prev : 0, dd: peak > 0 ? (eq - peak) / peak : 0 };
  });
  const fr = fills
    .slice(-30)
    .reverse()
    .map((f) => `<tr><td class="n">${esc(new Date(f.at).toISOString().slice(0, 16).replace('T', ' '))}</td><td>${esc(f.symbol.replace('_idr', '').toUpperCase())}</td><td>${f.side === 'buy' ? pill('buy', 'neutral') : pill('sell', 'warn')}</td><td class="n">${num(f.qty, 4)}</td><td class="n">${num(f.price, f.price < 10 ? 4 : 0)}</td><td class="n">${idr(f.feeIdr)}</td><td class="n ${f.side === 'sell' ? cls(f.pnlIdr) : ''}">${f.side === 'sell' ? idr(f.pnlIdr) : '–'}</td></tr>`)
    .join('');
  const dr = days
    .slice(-30)
    .reverse()
    .map((d) => `<tr><td>${esc(d.asOf)}</td><td class="n">${idr(d.eq)}</td><td class="n ${cls(d.chg)}">${pc(d.chg, 2)}</td><td class="n ${cls(d.dd)}">${pc(d.dd, 2)}</td></tr>`)
    .join('');
  return `<section class="card"><h2>History &amp; P&amp;L</h2>
<div class="tiles"><div class="tile"><div class="l">Realized P&amp;L</div><div class="v ${cls(realizedIdr)}">${idr(realizedIdr)}</div></div><div class="tile"><div class="l">Fees paid</div><div class="v">${idr(feesIdr)}</div></div><div class="tile"><div class="l">Fills</div><div class="v">${fills.length}</div></div></div>
<details open><summary>Daily equity (last ${Math.min(30, days.length)})</summary><div class="scroll"><table><thead><tr><th>Bar</th><th class="n">Equity</th><th class="n">Day</th><th class="n">From peak</th></tr></thead><tbody>${dr || '<tr><td colspan="4" class="muted">No decisions yet.</td></tr>'}</tbody></table></div></details>
<details><summary>Fills (last ${Math.min(30, fills.length)})</summary><div class="scroll"><table><thead><tr><th class="n">Time (UTC)</th><th>Pair</th><th>Side</th><th class="n">Qty</th><th class="n">Price</th><th class="n">Fee</th><th class="n">Realized</th></tr></thead><tbody>${fr || '<tr><td colspan="7" class="muted">No fills yet.</td></tr>'}</tbody></table></div></details>
<p class="hint"><a href="${esc(csvHref)}">Download all fills as CSV</a></p></section>`;
}

export function renderLogSettings(events: string[], limits: { reserve: string; alloc: string }, fees: { buy: string; sell: string }): string {
  const ev = events
    .map((l) => {
      try {
        const o = JSON.parse(l) as Record<string, unknown>;
        const { t, event, ...rest } = o;
        return `<li><span class="muted">${esc(String(t ?? '').slice(5, 19).replace('T', ' '))}</span> <b>${esc(event ?? '')}</b> ${esc(JSON.stringify(rest).slice(0, 160))}</li>`;
      } catch {
        return `<li>${esc(l.slice(0, 200))}</li>`;
      }
    })
    .reverse()
    .join('');
  return `<section class="card"><h2>Log &amp; settings</h2>
<dl class="kv"><dt>Mode</dt><dd>PAPER (no real orders, no exchange keys)</dd><dt>Strategy</dt><dd>Cross-sectional momentum rotation: top 3 of top-10 liquid, 12-day strength, EMA50, ATR(14)×2 stop, BTC regime + SMA100 guard, 12% drawdown breaker</dd><dt>Risk limits</dt><dd>IDR reserve ≥ ${esc(limits.reserve)}, crypto ≤ ${esc(limits.alloc)}</dd><dt>Fees assumed</dt><dd>buy ${esc(fees.buy)} · sell ${esc(fees.sell)} ${pill('unverified', 'warn')}</dd></dl>
<details open><summary>Recent daemon events (${events.length})</summary><ul class="hist">${ev || '<li>No events recorded yet.</li>'}</ul></details></section>`;
}

const VERDICT = {
  insufficient_data: ['collecting data', 'warn'],
  negative: ['not profitable after fees', 'bad'],
  marginal: ['marginal', 'warn'],
  positive: ['profitable after fees', 'good'],
} as const;

export function renderMaker(r: MakerReport | null): string {
  if (!r) return '<section class="card"><h2>Maker lab</h2><p class="muted">No study yet (the daemon runs it every 6 hours once book and trade data exists).</p></section>';
  const [txt, k] = VERDICT[r.verdict];
  const rows = r.pairs
    .filter((p) => p.bidsPosted > 0 || p.cycles > 0)
    .map((p) => `<tr><td>${esc(p.symbol.replace('_idr', '').toUpperCase())}</td><td class="n">${num(p.medianSpreadBps, 0)}</td><td class="n">${p.bidsPosted}</td><td class="n">${(p.bidFillRate * 100).toFixed(0)}%</td><td class="n">${p.cycles}</td><td class="n">${p.makerExits}/${p.stops}/${p.timeouts}</td><td class="n ${cls(p.netIdr)}">${idr(p.netIdr)}</td></tr>`)
    .join('');
  return `<section class="card"><h2>Maker lab ${pill(txt, k)}</h2>
<p class="hint" style="margin-top:0">Replays recorded order books and trades as if resting limit orders had been placed at the best bid and sold at the best ask, with conservative queue fills. This is research only; nothing here trades.</p>
<dl class="kv"><dt>Data covered</dt><dd>${num(r.coverageHours, 1)} hours of ${r.windowDays} requested days (a verdict needs ≥72 h and ≥30 closed cycles)</dd><dt>Closed cycles</dt><dd>${r.total.cycles} · net ${idr(r.total.netIdr)} (open inventory ${idr(r.total.openNetIdr)})</dd><dt>Estimate per day</dt><dd>${r.verdict === 'insufficient_data' ? 'not enough data yet' : idr(r.total.netPerDayIdr)}</dd><dt>Assumed round-trip fee</dt><dd>${r.assumptions.roundTripFeePct}% ${pill('unverified', 'warn')} · size ${idr(r.assumptions.notionalIdr)} · quote only when spread ≥ ${r.assumptions.minSpreadBps} bps</dd></dl>
<details><summary>Per pair</summary><div class="scroll"><table><thead><tr><th>Pair</th><th class="n">Spread bps</th><th class="n">Bids</th><th class="n">Fill</th><th class="n">Cycles</th><th class="n">Exit m/s/t</th><th class="n">Net</th></tr></thead><tbody>${rows || '<tr><td colspan="7" class="muted">No quotes were placed yet.</td></tr>'}</tbody></table></div></details></section>`;
}
