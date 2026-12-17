import fs from 'node:fs';
import pg from 'pg';
import { adxSeries, emaSeries, regimeSeries, smaSeries } from '@algo/strategy';
import type { Bar } from '@algo/strategy';
import type { MakerReport } from './maker/run.js';
import type { PaperState, TickReport } from './state.js';
import { badge, barDate, coin, esc, idr, num, price, spct, table, tone, wib, wibShort } from './ui.js';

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

const mb = (b: number): string => (b >= 1e9 ? `${(b / 1e9).toLocaleString('id-ID', { maximumFractionDigits: 2 })} GB` : `${(b / 1e6).toLocaleString('id-ID', { maximumFractionDigits: 1 })} MB`);
const REGIME: Record<string, string> = { BULL: 'naik', BEAR: 'turun', SIDEWAYS: 'mendatar' };

/** V2's view of the market at the last decision: every pair it follows with the numbers it ranks on. */
export function renderMarket(m: MarketSnapshot | null): string {
  if (!m) return '<section><h2>Keputusan terakhir</h2><p class="empty">Belum ada ringkasan pasar. Ringkasan dibuat setelah keputusan harian berikutnya.</p></section>';
  const b = m.btc;
  const lede = b
    ? `Penutupan ${barDate(m.asOf)}. BTC ${price(b.close)}, rata-rata 50 hari ${b.sma50 === null ? '–' : price(b.sma50)}, rata-rata 100 hari ${b.sma100 === null ? '–' : price(b.sma100)}. Tren BTC ${REGIME[b.regime ?? ''] ?? b.regime ?? '–'}${b.adx !== null ? ` (kekuatan tren ADX ${num(b.adx, 0)})` : ''}.`
    : 'Data BTC belum tersedia.';
  const label = { held: ['Dipegang', 'good'], target: ['Akan dibeli', 'good'], eligible: ['Memenuhi syarat', 'plain'], filtered: ['Tidak lolos', 'plain'] } as const;
  const rows = m.rows.map((r) => [
    esc(coin(r.symbol)),
    price(r.close),
    `<span class="${tone(r.chg1d)}">${spct(r.chg1d)}</span>`,
    `<span class="${tone(r.mom12)}">${spct(r.mom12)}</span>`,
    `<span class="${tone(r.rs)}">${spct(r.rs)}</span>`,
    r.aboveEma ? 'Ya' : 'Tidak',
    r.liqRank ? String(r.liqRank) : '–',
    badge(label[r.status][0], label[r.status][1]),
  ]);
  const top = rows.slice(0, 10);
  const rest = rows.slice(10);
  const cols = [{ label: 'Koin' }, { label: 'Harga', num: true }, { label: '1 hari', num: true }, { label: '12 hari', num: true }, { label: 'Vs BTC', num: true }, { label: 'Di atas EMA50' }, { label: 'Peringkat likuiditas', num: true }, { label: 'Status' }];
  return `<section><h2>Keputusan terakhir</h2><p class="lede">${esc(lede)}</p>
${table(cols, top, 'Belum ada data.')}
${rest.length ? `<details><summary>Tampilkan ${rest.length} koin lainnya</summary>${table(cols, rest)}</details>` : ''}
<p class="note">Koin dibeli hanya bila tren BTC naik dan BTC di atas rata-rata 100 hari, koin termasuk 10 paling likuid, naik dalam 12 hari, di atas EMA50, dan lebih kuat dari BTC. Dari yang lolos, 3 terkuat dipilih.</p></section>`;
}

/**
 * Pairs the collector follows live (a ticker in the last 6 hours) vs pairs it no longer follows, and which live
 * ones are late. Hourly candles arrive with the collector's hourly pass, so a newest candle that OPENED up to ~3
 * hours ago is normal; tickers are polled every few seconds.
 */
export function healthSplit(h: HealthSnapshot): { live: HealthSnapshot['pairs']; dropped: HealthSnapshot['pairs']; stale: HealthSnapshot['pairs'] } {
  const live = h.pairs.filter((p) => p.tickerAgeSec !== null);
  const dropped = h.pairs.filter((p) => p.tickerAgeSec === null);
  const stale = live.filter((p) => p.candleAgeMin === null || p.candleAgeMin > 190 || (p.tickerAgeSec ?? 0) > 300);
  return { live, dropped, stale };
}

/** Collector freshness per pair and database size (system page). */
export function renderHealth(h: HealthSnapshot | null, hb: { at?: number } | null, now: number): string {
  if (!h) return '<section><h2>Kesehatan data</h2><p class="empty">Belum ada pemeriksaan. Program memeriksa data setiap 5 menit.</p></section>';
  const { live, dropped, stale } = healthSplit(h);
  const ok = stale.length === 0 && h.perHour.tickers > 0;
  const isStale = new Set(stale.map((p) => p.symbol));
  const rows = [...live]
    .sort((a, b) => Number(isStale.has(b.symbol)) - Number(isStale.has(a.symbol)) || a.symbol.localeCompare(b.symbol))
    .map((p) => [esc(coin(p.symbol)), p.candleAgeMin === null ? '–' : `${p.candleAgeMin} menit`, p.tickerAgeSec === null ? '–' : `${p.tickerAgeSec} detik`, isStale.has(p.symbol) ? badge('Terlambat', 'warn') : badge('Baik', 'good')]);
  return `<section><h2>Kesehatan data</h2>
<p class="lede">${ok ? `Semua ${live.length} koin yang dipantau langsung mendapat data baru.` : `${stale.length} dari ${live.length} koin yang dipantau langsung datanya terlambat.`} Diperiksa ${Math.max(0, Math.round((now - h.at) / 60_000))} menit lalu${hb?.at ? '' : ' (program belum melapor)'}.${dropped.length ? ` Tidak dipantau langsung lagi: ${esc(dropped.map((p) => coin(p.symbol)).join(', '))}.` : ''}</p>
<dl class="kv"><dt>Data masuk 1 jam terakhir</dt><dd>${num(h.perHour.tickers)} harga, ${num(h.perHour.trades)} transaksi, ${num(h.perHour.books)} buku order, ${num(h.perHour.candles)} candle</dd>
<dt>Ukuran database</dt><dd>${mb(h.dbBytes)}</dd></dl>
<details><summary>Kesegaran data per koin (${live.length})</summary>${table([{ label: 'Koin' }, { label: 'Candle 1 jam terbaru', num: true }, { label: 'Harga terbaru', num: true }, { label: 'Status' }], rows)}</details>
<details><summary>Tabel terbesar</summary>${table([{ label: 'Tabel' }, { label: 'Ukuran', num: true }], h.tables.map((t) => [esc(t.name), mb(t.bytes)]))}</details></section>`;
}

/** Realized P&L, fees, daily equity and fills of one paper account. */
export function renderHistory(st: PaperState, csvHref = '/export/fills.csv'): string {
  const { fills, feesIdr, realizedIdr } = buildFills(st);
  const decided = st.reports.filter((r) => !r.skipped);
  let peak = 0;
  const days = decided.map((r, i) => {
    const eq = Number(r.equityIdr);
    peak = Math.max(peak, eq);
    const prev = i > 0 ? Number((decided[i - 1] as TickReport).equityIdr) : eq;
    return { asOf: r.asOf, eq, chg: prev > 0 ? (eq - prev) / prev : 0, dd: peak > 0 ? (eq - peak) / peak : 0 };
  });
  const fr = fills
    .slice(-30)
    .reverse()
    .map((f) => [
      esc(wib(f.at).replace(' WIB', '')),
      esc(coin(f.symbol)),
      f.side === 'buy' ? badge('Beli', 'plain') : badge('Jual', 'warn'),
      num(f.qty, 8),
      price(f.price),
      idr(f.feeIdr),
      f.side === 'sell' ? `<span class="${tone(f.pnlIdr)}">${idr(f.pnlIdr)}</span>` : '–',
    ]);
  const dr = days
    .slice(-30)
    .reverse()
    .map((d) => [esc(barDate(d.asOf)), idr(d.eq), `<span class="${tone(d.chg)}">${spct(d.chg, 2)}</span>`, `<span class="${tone(d.dd)}">${spct(d.dd, 2)}</span>`]);
  return `<section><h2>Laba-rugi dan transaksi</h2>
<dl class="kv"><dt>Laba-rugi terealisasi</dt><dd class="${tone(realizedIdr)}">${idr(realizedIdr)}</dd><dt>Biaya dibayar</dt><dd>${idr(feesIdr)}</dd><dt>Jumlah transaksi</dt><dd>${fills.length}</dd></dl>
<details><summary>Transaksi terakhir (${Math.min(30, fills.length)})</summary>${table([{ label: 'Waktu (WIB)' }, { label: 'Koin' }, { label: 'Sisi' }, { label: 'Jumlah', num: true }, { label: 'Harga', num: true }, { label: 'Biaya', num: true }, { label: 'Laba-rugi', num: true }], fr, 'Belum ada transaksi.')}</details>
<details><summary>Nilai akun per hari (${Math.min(30, days.length)})</summary>${table([{ label: 'Penutupan' }, { label: 'Nilai akun', num: true }, { label: 'Hari itu', num: true }, { label: 'Dari puncak', num: true }], dr, 'Belum ada keputusan.')}</details>
<p class="note"><a href="${esc(csvHref)}" download>Unduh semua transaksi (CSV)</a></p></section>`;
}

const SKIPS: Record<string, string> = {
  ok: 'selesai',
  no_benchmark_data: 'data BTC belum ada, dicoba lagi',
  stale_bars: 'data harian belum terbaru',
  already_ran_for_bar: 'sudah diputuskan',
  wide_data_incomplete: 'menunggu data seluruh pasar',
  partial_data_exits_only: 'data belum lengkap, hanya penjualan',
  error: 'gagal',
  starting: 'baru mulai',
};
const VERDICT_TXT: Record<string, string> = { insufficient_data: 'masih mengumpulkan data', negative: 'rugi setelah biaya', marginal: 'hampir impas', positive: 'untung setelah biaya' };

/** One daemon event line in plain words (untrusted text is escaped by the caller). */
export function describeEvent(o: Record<string, unknown>): string {
  const r = String(o.result ?? '');
  const bar = o.asOf ? ` (penutupan ${barDate(String(o.asOf))})` : '';
  const err = o.error ? `: ${String(o.error).slice(0, 140)}` : '';
  switch (o.event) {
    case 'daemon_start':
      return 'Program paper dimulai';
    case 'tick':
      return `Keputusan Strategi V2: ${SKIPS[r] ?? r}${bar}`;
    case 'vote_tick':
      return `Keputusan Strategi Vote: ${SKIPS[r] ?? r}${bar}`;
    case 'tick_error':
      return `Keputusan Strategi V2 gagal${err}`;
    case 'vote_tick_error':
      return `Keputusan Strategi Vote gagal${err}`;
    case 'maker_lab':
      return `Riset maker: ${VERDICT_TXT[String(o.verdict)] ?? String(o.verdict)}, ${num(Number(o.hours), 1)} jam data, ${num(Number(o.cycles))} siklus, hasil bersih ${idr(Number(o.netIdr))}`;
    case 'control':
      return `Operator menekan ${String(o.action)}`;
    case 'flatten':
      return 'Semua posisi Strategi V2 ditutup atas permintaan operator';
    case 'flatten_vote':
      return 'Semua posisi Strategi Vote ditutup atas permintaan operator';
    case 'no_state':
      return 'File akun belum ada';
    default:
      return `${String(o.event ?? 'kejadian')}${err}`;
  }
}

/** Recent daemon events, newest first, in plain words. */
export function renderLog(events: string[]): string {
  const items = events
    .map((l) => {
      try {
        const o = JSON.parse(l) as Record<string, unknown>;
        const t = Date.parse(String(o.t ?? ''));
        const bad = String(o.event ?? '').endsWith('_error') || o.result === 'error';
        return `<li><time>${Number.isFinite(t) ? esc(wibShort(t)) : '–'}</time><span class="${bad ? 'down' : ''}">${esc(describeEvent(o))}</span></li>`;
      } catch {
        return `<li><time>–</time><span>${esc(l.slice(0, 200))}</span></li>`;
      }
    })
    .reverse()
    .join('');
  return `<section><h2>Catatan kejadian</h2><p class="lede">Yang dilakukan program paper, terbaru di atas.</p><ul class="log">${items || '<li><time>–</time><span>Belum ada kejadian.</span></li>'}</ul></section>`;
}

/** What the system runs with: mode, strategies, limits and the (unverified) fee assumption. */
export function renderSettings(limits: { reserve: string; alloc: string }, fees: { buy: string; sell: string }): string {
  return `<section><h2>Pengaturan</h2><dl class="kv">
<dt>Mode</dt><dd>Simulasi (paper). Tidak ada order sungguhan dan tidak ada kunci API bursa.</dd>
<dt>Strategi V2</dt><dd>Rotasi momentum: 3 koin terkuat dari 10 paling likuid (kekuatan 12 hari, di atas EMA50), stop 2×ATR(14), hanya saat tren BTC naik dan BTC di atas rata-rata 100 hari, berhenti bila turun 12% dari puncak.</dd>
<dt>Strategi Vote</dt><dd>Voting momentum: koin dari 10 paling likuid dengan minimal 3 dari 6 sinyal, hanya saat BTC di atas rata-rata 50 dan 200 hari; lewati funding/volume sepertiga teratas; risiko 0,3% per posisi; keluar 3×ATR di bawah penutupan tertinggi atau setelah 60 hari.</dd>
<dt>Batas risiko</dt><dd>Cadangan rupiah minimal ${esc(limits.reserve)}, porsi kripto maksimal ${esc(limits.alloc)}.</dd>
<dt>Biaya yang dipakai</dt><dd>Beli ${esc(fees.buy)}, jual ${esc(fees.sell)} ${badge('belum diverifikasi', 'warn')}</dd>
</dl></section>`;
}

/** Kept for callers of the old combined panel. */
export function renderLogSettings(events: string[], limits: { reserve: string; alloc: string }, fees: { buy: string; sell: string }): string {
  return renderLog(events) + renderSettings(limits, fees);
}

const VERDICT = {
  insufficient_data: ['Masih mengumpulkan data', 'warn'],
  negative: ['Rugi setelah biaya', 'bad'],
  marginal: ['Hampir impas', 'warn'],
  positive: ['Untung setelah biaya', 'good'],
} as const;

/** Research only: what passive (maker) quoting would have earned on the recorded books. */
export function renderMaker(r: MakerReport | null): string {
  if (!r) return '<section><h2>Riset order maker</h2><p class="empty">Belum ada hasil. Program menjalankannya setiap 6 jam setelah ada data buku order.</p></section>';
  const [txt, k] = VERDICT[r.verdict];
  const rows = r.pairs
    .filter((p) => p.bidsPosted > 0 || p.cycles > 0)
    .map((p) => [esc(coin(p.symbol)), num(p.medianSpreadBps, 0), String(p.bidsPosted), `${(p.bidFillRate * 100).toFixed(0)}%`, String(p.cycles), `${p.makerExits}/${p.stops}/${p.timeouts}`, `<span class="${tone(p.netIdr)}">${idr(p.netIdr)}</span>`]);
  return `<section><h2>Riset order maker ${badge(txt, k)}</h2>
<p class="lede">Simulasi ulang: seolah-olah memasang order beli di harga bid terbaik dan menjual di ask terbaik pada buku order yang terekam. Hanya riset, tidak ada yang diperdagangkan.</p>
<dl class="kv"><dt>Data terkumpul</dt><dd>${num(r.coverageHours, 1)} jam dari ${r.windowDays} hari yang diminta (hasil baru bisa dinilai setelah minimal 72 jam dan 30 siklus)</dd>
<dt>Siklus selesai</dt><dd>${r.total.cycles}, hasil bersih <span class="${tone(r.total.netIdr)}">${idr(r.total.netIdr)}</span> (stok terbuka ${idr(r.total.openNetIdr)})</dd>
<dt>Perkiraan per hari</dt><dd>${r.verdict === 'insufficient_data' ? 'data belum cukup' : idr(r.total.netPerDayIdr)}</dd>
<dt>Asumsi</dt><dd>biaya bolak-balik ${String(r.assumptions.roundTripFeePct).replace('.', ',')}% ${badge('belum diverifikasi', 'warn')}, ukuran ${idr(r.assumptions.notionalIdr)}, hanya saat spread minimal ${r.assumptions.minSpreadBps} bps</dd></dl>
<details><summary>Per koin</summary>${table([{ label: 'Koin' }, { label: 'Spread (bps)', num: true }, { label: 'Order beli', num: true }, { label: 'Terisi', num: true }, { label: 'Siklus', num: true }, { label: 'Keluar maker/stop/waktu', num: true }, { label: 'Hasil bersih', num: true }], rows, 'Belum ada order yang dipasang.')}</details></section>`;
}
