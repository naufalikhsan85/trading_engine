import fs from 'node:fs';
import pg from 'pg';
import { badge, coin, esc, num, shell, table, wib } from './ui.js';

/**
 * "Biaya nyata": what it would REALLY cost to buy and sell on Indodax, measured from the order books the collector
 * already stores, against the cost the paper account assumes. READ ONLY: nothing here feeds a decision and no order
 * is ever sent. The paper account fills at the best ask plus an assumed 0.10% slippage; this report checks whether
 * the real book would have given that price for the size we trade, and for larger sizes.
 */
export const REALITY_FILE = 'reality.json';
/** One-line plain-text summary of the report, read by the housekeeping container for its daily digest. */
export const REALITY_SUMMARY_FILE = 'reality-summary.txt';
/** The slippage the paper account assumes on top of the best quote, per side (see config.ts). */
export const ASSUMED_SLIP_BPS = 10;
/** Trading fees the paper account charges (see LEGACY_FEES): buy 0.2111%, sell 0.4211%. */
export const FEE_BPS = { buy: 21.11, sell: 42.11 };
/** Order sizes in IDR: the paper cap per position (5% of Rp10 jt), then 5x and 20x of it. */
export const SIZES = [500_000, 2_500_000, 10_000_000] as const;
const MIN_SAMPLES = 20;
const MAX_PAIRS = 40;
const DAY = 86_400_000;

export type Level = [price: number, qty: number];
export interface BookSnap {
  bids: Level[];
  asks: Level[];
}

/**
 * Pure. Average price for trading `notional` IDR through `levels` (best first). Buying spends the notional up the
 * asks; selling sells the quantity worth `notional` at the best bid, down the bids.
 * `impactBps` is the cost against the best quote (always >= 0); `filled` is false when the stored levels run out.
 */
export function walkBook(levels: readonly Level[], notional: number, side: 'buy' | 'sell'): { impactBps: number; filled: boolean } | null {
  const best = levels[0];
  if (!best || !(best[0] > 0) || !(notional > 0)) return null;
  let qtyLeft = side === 'buy' ? 0 : notional / best[0];
  let idrLeft = side === 'buy' ? notional : 0;
  let cost = 0; // IDR spent (buy) or received (sell)
  let qty = 0;
  for (const [p, q] of levels) {
    if (!(p > 0) || !(q > 0)) continue;
    if (side === 'buy') {
      const take = Math.min(q, idrLeft / p);
      cost += take * p;
      qty += take;
      idrLeft -= take * p;
      if (idrLeft <= 1e-9) break;
    } else {
      const take = Math.min(q, qtyLeft);
      cost += take * p;
      qty += take;
      qtyLeft -= take;
      if (qtyLeft <= 1e-12) break;
    }
  }
  if (qty <= 0) return null;
  const filled = side === 'buy' ? idrLeft <= 1e-6 * notional : qtyLeft <= 1e-9 * (notional / best[0]);
  const avg = cost / qty;
  const impact = side === 'buy' ? avg / best[0] - 1 : 1 - avg / best[0];
  return { impactBps: Math.max(0, impact) * 10_000, filled };
}

const sorted = (a: number[]): number[] => [...a].sort((x, y) => x - y);
export function quantile(a: number[], q: number): number {
  if (a.length === 0) return NaN;
  const s = sorted(a);
  const i = (s.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return s[lo]! + (s[hi]! - s[lo]!) * (i - lo);
}

export interface SizeStat {
  size: number;
  /** Median / 90th percentile of the buy and sell impact, bps against the best quote. */
  buyMed: number;
  buyP90: number;
  sellMed: number;
  sellP90: number;
  /** Share of snapshots where buying or selling cost MORE than the assumed slippage. */
  overAssumed: number;
  /** Share of snapshots where the 20 stored levels could not absorb the order. */
  thin: number;
}
export interface PairReality {
  pair: string;
  samples: number;
  spreadMedBps: number;
  sizes: SizeStat[];
}

/** Pure: cost statistics of one pair over many book snapshots. Null when there are too few usable snapshots. */
export function pairReality(pair: string, snaps: readonly BookSnap[], sizes: readonly number[] = SIZES): PairReality | null {
  const spreads: number[] = [];
  const per = sizes.map(() => ({ buy: [] as number[], sell: [] as number[], over: 0, thin: 0, n: 0 }));
  let used = 0;
  for (const s of snaps) {
    const bid = s.bids[0]?.[0];
    const ask = s.asks[0]?.[0];
    if (!bid || !ask || !(bid > 0) || !(ask >= bid)) continue;
    used++;
    spreads.push(((ask - bid) / ((ask + bid) / 2)) * 10_000);
    sizes.forEach((size, i) => {
      const b = walkBook(s.asks, size, 'buy');
      const x = walkBook(s.bids, size, 'sell');
      if (!b || !x) return;
      const p = per[i]!;
      p.n++;
      // An order the stored levels cannot absorb is counted as "thin", and its impact is a lower bound.
      p.buy.push(b.impactBps);
      p.sell.push(x.impactBps);
      if (!b.filled || !x.filled) p.thin++;
      if (b.impactBps > ASSUMED_SLIP_BPS || x.impactBps > ASSUMED_SLIP_BPS) p.over++;
    });
  }
  if (used < MIN_SAMPLES) return null;
  return {
    pair,
    samples: used,
    spreadMedBps: quantile(spreads, 0.5),
    sizes: sizes.map((size, i) => {
      const p = per[i]!;
      return {
        size,
        buyMed: quantile(p.buy, 0.5),
        buyP90: quantile(p.buy, 0.9),
        sellMed: quantile(p.sell, 0.5),
        sellP90: quantile(p.sell, 0.9),
        overAssumed: p.n ? p.over / p.n : 0,
        thin: p.n ? p.thin / p.n : 0,
      };
    }),
  };
}

export interface RealityFile {
  version: 1;
  at: number;
  from: number;
  to: number;
  pairs: PairReality[];
  /** Pairs with books that had too few usable snapshots to judge. */
  skipped: number;
}

/** Reads a day of stored books (sampled: one per 5-minute window) and measures each pair. */
export async function buildReality(url: string, now: number): Promise<RealityFile> {
  const pool = new pg.Pool({ connectionString: url, max: 1, options: '-c default_transaction_read_only=on' });
  try {
    const from = now - DAY;
    const syms = await pool.query<{ symbol: string }>(
      `select distinct symbol from md_orderbook_snapshots where exchange = 'indodax' and ts >= $1 and ts < $2 and symbol like '%\\_idr' order by symbol`,
      [now - 3_600_000, now],
    );
    const pairs: PairReality[] = [];
    let skipped = 0;
    for (const { symbol } of syms.rows.slice(0, MAX_PAIRS * 2)) {
      const rows = await pool.query<{ bids: [string, string][]; asks: [string, string][] }>(
        `select bids, asks from (
           select distinct on (ts / 300000) ts, bids, asks from md_orderbook_snapshots
           where exchange = 'indodax' and symbol = $1 and ts >= $2 and ts < $3
           order by ts / 300000, ts
         ) s order by ts limit 400`,
        [symbol, from, now],
      );
      const lv = (r: [string, string][]): Level[] => r.map(([p, q]) => [Number(p), Number(q)] as Level);
      const r = pairReality(symbol, rows.rows.map((x) => ({ bids: lv(x.bids), asks: lv(x.asks) })));
      if (r) pairs.push(r);
      else skipped++;
    }
    pairs.sort((a, b) => (a.sizes[0]?.buyMed ?? 0) - (b.sizes[0]?.buyMed ?? 0));
    return { version: 1, at: now, from, to: now, pairs: pairs.slice(0, MAX_PAIRS), skipped };
  } finally {
    await pool.end();
  }
}

export function writeReality(dir: string, r: RealityFile): void {
  const tmp = `${dir}/${REALITY_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(r));
  fs.renameSync(tmp, `${dir}/${REALITY_FILE}`);
  const line = summaryLine(r);
  if (line) {
    const t2 = `${dir}/${REALITY_SUMMARY_FILE}.tmp`;
    fs.writeFileSync(t2, line);
    fs.renameSync(t2, `${dir}/${REALITY_SUMMARY_FILE}`);
  }
}

const bps = (v: number): string => (Number.isFinite(v) ? `${v.toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}` : '–');
const pc = (v: number): string => `${Math.round(v * 100)}%`;
const idrShort = (v: number): string => (v >= 1_000_000 ? `Rp${num(v / 1_000_000, 1)} jt` : `Rp${num(v / 1000)} rb`);

export interface Verdict {
  kind: 'good' | 'warn' | 'bad';
  label: string;
  text: string;
}
/** Pure: the headline judgement for the order size we actually trade (the first size). */
export function verdictFor(r: RealityFile | null): Verdict | null {
  if (!r || r.pairs.length === 0) return null;
  const at = r.pairs.map((p) => p.sizes[0]!).filter(Boolean);
  const med = quantile(at.map((s) => Math.max(s.buyMed, s.sellMed)), 0.5);
  const worst = quantile(at.map((s) => Math.max(s.buyP90, s.sellP90)), 0.5);
  const bad = r.pairs.filter((p) => p.sizes[0] && p.sizes[0].overAssumed > 0.25).length;
  const head = `Pada ukuran posisi paper (${idrShort(SIZES[0])}), biaya tambahan nyata di buku order biasanya ${bps(med)} bps per sisi (asumsi paper: ${ASSUMED_SLIP_BPS} bps).`;
  if (med <= ASSUMED_SLIP_BPS && bad === 0) return { kind: 'good', label: 'Asumsi biaya cukup', text: head };
  if (med <= ASSUMED_SLIP_BPS) return { kind: 'warn', label: 'Cukup untuk sebagian besar koin', text: `${head} ${bad} koin sering lebih mahal dari asumsi.` };
  return { kind: 'bad', label: 'Asumsi biaya terlalu murah', text: `${head} Hasil paper bisa terlalu bagus (kasus buruk: ${bps(worst)} bps).` };
}

const KEY_CSS = `.key{margin:10px 0 0;padding-left:20px;font-size:14px;max-width:72ch}.key li{margin:4px 0}`;

/** Pure: the report in a few plain sentences on one line (no markup), or null without data. */
export function summaryLine(r: RealityFile | null): string | null {
  const v = verdictFor(r);
  if (!r || !v) return null;
  const worst = [...r.pairs].sort((a, b) => Math.max(b.sizes[0]!.buyP90, b.sizes[0]!.sellP90) - Math.max(a.sizes[0]!.buyP90, a.sizes[0]!.sellP90)).slice(0, 3);
  const w = worst.map((p) => `${coin(p.pair)} ${bps(Math.max(p.sizes[0]!.buyP90, p.sizes[0]!.sellP90))} bps`).join(', ');
  const big = r.pairs.filter((p) => Math.max(p.sizes[2]!.buyP90, p.sizes[2]!.sellP90) > 30).length;
  return `${v.label}. ${v.text} Terukur ${r.pairs.length} koin. Kasus buruk terbesar di ukuran paper: ${w}. Pada ${idrShort(SIZES[2])}, ${big} dari ${r.pairs.length} koin punya kasus buruk di atas 30 bps.`;
}

export function renderReality(r: RealityFile | null, now: number): string {
  let body: string;
  const v = verdictFor(r);
  if (!r || !v) {
    body = `<section class="hero"><p class="state">Belum ada data biaya</p><p class="why">Laporan dibuat dari buku order yang disimpan kolektor, setiap jam. Buka lagi sebentar lagi.</p></section>`;
  } else {
    const rows = r.pairs.map((p) => {
      const s = p.sizes;
      const cell = (x: SizeStat): string => `${bps(Math.max(x.buyMed, x.sellMed))} <span class="empty">(buruk ${bps(Math.max(x.buyP90, x.sellP90))})</span>${x.thin > 0.1 ? ' ' + badge('buku tipis', 'warn') : ''}`;
      return [esc(coin(p.pair)), bps(p.spreadMedBps), cell(s[0]!), cell(s[1]!), cell(s[2]!), pc(s[0]!.overAssumed)];
    });
    const dayBps = ASSUMED_SLIP_BPS * 2 + FEE_BPS.buy + FEE_BPS.sell;
    body = `<section class="hero"><p class="state ${v.kind === 'good' ? 'in' : v.kind === 'bad' ? 'bad' : 'warn'}">${esc(v.label)}</p>
<p class="why">${esc(v.text)}</p>
<p class="meta">Dihitung dari ${r.pairs.length} koin, contoh buku order 24 jam terakhir (sampai ${esc(wib(r.to))}). Hanya membaca data; tidak ada order yang dikirim. Bukan saran investasi.</p></section>
<section><h2>Biaya tambahan per sisi, dibanding harga terbaik</h2>
<p class="lede">Angka dalam bps (100 bps = 1%). Selisih harga beli-jual (spread) sudah ada di harga terbaik, jadi di sini yang dihitung hanya biaya karena order menyapu beberapa tingkat harga. Di dalam kurung: kasus buruk (persentil ke-90). Kolom terakhir: seberapa sering order sebesar posisi paper lebih mahal dari asumsi ${ASSUMED_SLIP_BPS} bps.</p>
${table(
  [{ label: 'Koin' }, { label: 'Spread (bps)', num: true }, { label: idrShort(SIZES[0]), num: true }, { label: idrShort(SIZES[1]), num: true }, { label: idrShort(SIZES[2]), num: true }, { label: 'Lebih mahal dari asumsi', num: true }],
  rows,
)}</section>
<section><h2>Cara membaca</h2><ul class="key">
<li>Satu putaran beli lalu jual di paper dihitung ${bps(dayBps)} bps: biaya tambahan ${ASSUMED_SLIP_BPS} bps di tiap sisi ditambah biaya transaksi ${bps(FEE_BPS.buy)} dan ${bps(FEE_BPS.sell)} bps.</li>
<li>Ukuran ${idrShort(SIZES[1])} dan ${idrShort(SIZES[2])} menunjukkan apa yang terjadi bila modal dibesarkan nanti.</li>
<li>"Buku tipis" berarti 20 tingkat harga yang kami simpan tidak cukup menampung order; angkanya lalu batas bawah, biaya sebenarnya lebih besar.</li>
<li>Ini harga yang terlihat di buku. Order nyata bisa tertinggal karena buku bergerak saat order dikirim, jadi anggap hasil ini batas bawah.</li>
</ul></section>`;
  }
  body += `<footer>Laporan dibuat ${r ? esc(wib(r.at)) : 'belum'}. Halaman dibuat ${esc(wib(now))}.</footer>`;
  return shell({ title: 'Biaya nyata', page: 'reality', body, extraCss: KEY_CSS });
}
