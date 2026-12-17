import fs from 'node:fs';
import pg from 'pg';
import { seriesProblem, type VoteBar } from '@algo/strategy';
import { badge, coin, esc, idr, spct, table, wib } from './ui.js';

/**
 * "Sedang ramai": what is trending (CoinGecko snapshots stored by the collector) and which Indodax pairs are
 * moving (computed from our own daily candles, ~300 pairs). INFORMATION ONLY: nothing here feeds a decision, and
 * our research found that attention spikes tend to be followed by under-performance.
 */
export const TRENDING_FILE = 'trending.json';
export const MIN_TURNOVER = 100_000_000; // Rp/day: below this a pair is too thin to be a sensible "pick"
const TOP = 15;

export interface TrendCoin {
  rank: number;
  symbol: string;
  name: string;
  marketCapRank: number | null;
  /** Indodax pair when this coin trades against IDR there. */
  pair: string | null;
  change7d: number | null;
}
export interface Mover {
  pair: string;
  change7d: number;
  change30d: number;
  turnover: number;
  surge: number;
  watched: boolean;
}
export interface TrendingFile {
  version: 1;
  at: number;
  snapshotAt: number | null;
  coins: TrendCoin[];
  categories: string[];
  gainers: Mover[];
  surging: Mover[];
  pairsScanned: number;
}

export interface CandleRow {
  symbol: string;
  openTime: number;
  close: number;
  volume: number;
}

const DAY = 86_400_000;

/** Pure: per-pair 7d / 30d change, 30-day turnover and 7d-vs-30d turnover surge from daily bars. */
export function computeMovers(rows: CandleRow[], now: number, watch: ReadonlySet<string>): { all: Mover[]; scanned: number } {
  const by = new Map<string, CandleRow[]>();
  for (const r of rows) {
    if (!r.symbol.endsWith('_idr') || !(r.close > 0)) continue;
    let a = by.get(r.symbol);
    if (!a) by.set(r.symbol, (a = []));
    a.push(r);
  }
  const all: Mover[] = [];
  for (const [pair, raw] of by) {
    const b = raw.sort((x, y) => x.openTime - y.openTime).slice(-31);
    if (b.length < 31 || now - b[b.length - 1]!.openTime > 3 * DAY) continue;
    if (seriesProblem(b.map((r): VoteBar => ({ time: r.openTime, open: r.close, high: r.close, low: r.close, close: r.close, volume: r.volume })))) continue;
    const t = (a: CandleRow[]): number => a.reduce((s, r) => s + r.close * r.volume, 0) / a.length;
    const turnover30 = t(b.slice(-30));
    const turnover7 = t(b.slice(-7));
    if (!(turnover30 >= MIN_TURNOVER)) continue;
    const last = b[b.length - 1]!.close;
    all.push({ pair, change7d: last / b[b.length - 8]!.close - 1, change30d: last / b[0]!.close - 1, turnover: turnover30, surge: turnover7 / turnover30, watched: watch.has(pair) });
  }
  return { all, scanned: by.size };
}

export async function buildTrending(url: string, now: number, watch: ReadonlySet<string>): Promise<TrendingFile> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const c = await client.query<{ symbol: string; open_time: string; close: number; volume: number }>(
      `select symbol, open_time, close::float8 as close, volume::float8 as volume from md_candles where exchange = 'indodax' and "interval" = '1d' and open_time >= $1`,
      [now - 45 * DAY],
    );
    const rows = c.rows.map((r) => ({ symbol: r.symbol, openTime: Number(r.open_time), close: r.close, volume: r.volume }));
    const { all, scanned } = computeMovers(rows, now, watch);
    const change7 = new Map(all.map((m) => [m.pair, m.change7d]));
    const pairs = new Set(rows.map((r) => r.symbol));
    const snap = await client.query<{ ts: string }>(`select max(ts) as ts from md_trending where source = 'coingecko'`);
    const ts = snap.rows[0]?.ts ? Number(snap.rows[0].ts) : null;
    const coins: TrendCoin[] = [];
    const categories: string[] = [];
    if (ts !== null) {
      const t = await client.query<{ kind: string; rank: number; symbol: string; name: string; market_cap_rank: number | null }>(
        `select kind, rank, symbol, name, market_cap_rank from md_trending where source = 'coingecko' and ts = $1 order by kind, rank`,
        [ts],
      );
      for (const r of t.rows) {
        if (r.kind === 'category') categories.push(r.name);
        else {
          const pair = `${r.symbol}_idr`;
          coins.push({ rank: r.rank, symbol: r.symbol, name: r.name, marketCapRank: r.market_cap_rank, pair: pairs.has(pair) ? pair : null, change7d: change7.get(pair) ?? null });
        }
      }
    }
    return {
      version: 1,
      at: now,
      snapshotAt: ts,
      coins,
      categories,
      gainers: [...all].sort((a, b) => b.change7d - a.change7d).slice(0, TOP),
      surging: [...all].sort((a, b) => b.surge - a.surge).slice(0, TOP),
      pairsScanned: scanned,
    };
  } finally {
    await client.end();
  }
}

export function writeTrending(dir: string, t: TrendingFile): void {
  const tmp = `${dir}/${TRENDING_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(t));
  fs.renameSync(tmp, `${dir}/${TRENDING_FILE}`);
}

const watchBadge = (w: boolean): string => (w ? badge('Dipantau strategi', 'good') : '<span class="empty">–</span>');
const mult = (v: number): string => `${v.toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}×`;

/** The "Sedang ramai" section (HTML, all values escaped). */
export function renderTrending(t: TrendingFile | null, watch: ReadonlySet<string>): string {
  const lede = `<p class="lede">Koin yang sedang ramai dicari di dunia (CoinGecko) dan koin Indodax yang sedang bergerak, dihitung dari data harian kita. <b>Hanya informasi, tidak memengaruhi keputusan beli.</b> Riset kami menemukan koin yang mendadak ramai cenderung kalah sesudahnya, jadi jangan dibaca sebagai sinyal beli.</p>`;
  if (!t) return `<section><h2>Sedang ramai</h2>${lede}<p class="empty">Data belum tersedia. Muncul beberapa menit setelah program paper berjalan dan collector mencatat tren pertamanya.</p></section>`;
  const trend = table(
    [{ label: 'Koin' }, { label: 'Urutan ramai', num: true }, { label: 'Di Indodax (IDR)' }, { label: '7 hari', num: true }, { label: 'Strategi' }],
    t.coins.map((c) => [
      `${esc(c.symbol.toUpperCase())} <span class="empty">${esc(c.name)}</span>`,
      String(c.rank),
      c.pair ? badge('Ada', 'good') : badge('Tidak ada', 'plain'),
      c.change7d === null ? '–' : `<span class="${c.change7d >= 0 ? 'up' : 'down'}">${esc(spct(c.change7d))}</span>`,
      c.pair ? watchBadge(watch.has(c.pair)) : '<span class="empty">–</span>',
    ]),
    'Belum ada catatan tren. Collector mencatatnya tiap 6 jam.',
  );
  const mv = (rows: Mover[], second: 'surge' | 'change30d'): string =>
    table(
      [{ label: 'Koin' }, { label: '7 hari', num: true }, { label: second === 'surge' ? 'Omzet 7 hari vs 30 hari' : '30 hari', num: true }, { label: 'Omzet harian', num: true }, { label: 'Strategi' }],
      rows.map((m) => [
        esc(coin(m.pair)),
        `<span class="${m.change7d >= 0 ? 'up' : 'down'}">${esc(spct(m.change7d))}</span>`,
        second === 'surge' ? esc(mult(m.surge)) : `<span class="${m.change30d >= 0 ? 'up' : 'down'}">${esc(spct(m.change30d))}</span>`,
        esc(idr(m.turnover)),
        watchBadge(m.watched),
      ]),
      'Belum cukup data harian.',
    );
  const when = t.snapshotAt ? `Catatan tren terakhir ${esc(wib(t.snapshotAt))}.` : 'Belum ada catatan tren.';
  return `<section><h2>Sedang ramai</h2>${lede}
<h3>Ramai dicari di dunia</h3>${trend}
<p class="meta">${when}${t.categories.length ? ` Kategori ramai: ${esc(t.categories.join(', '))}.` : ''}</p>
<h3>Naik terbanyak 7 hari di Indodax</h3>${mv(t.gainers, 'change30d')}
<h3>Omzet melonjak di Indodax</h3>${mv(t.surging, 'surge')}
<p class="meta">Dari ${esc(String(t.pairsScanned))} pasangan IDR; hanya yang omzet hariannya minimal ${esc(idr(MIN_TURNOVER))}. "Dipantau strategi" = masuk 10 koin paling likuid yang dinilai Strategi Vote. Strategi hanya memperdagangkan 10 koin itu karena riset menunjukkan menambah koin menurunkan hasil. Hasil masa lalu tidak menjamin hasil berikutnya.</p></section>`;
}

/** Pairs the vote strategy watches today (from vote-charts.json roles universe/held). */
export function watchedPairs(c: { pairs: { symbol: string; role: string }[] } | null): Set<string> {
  return new Set((c?.pairs ?? []).filter((p) => p.role === 'universe' || p.role === 'held').map((p) => p.symbol));
}
