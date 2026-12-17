import { smaArr, voteIndicators, VOTE_DEFAULTS, type VoteBar } from '@algo/strategy';
import { buildFills, type Fill } from './panels.js';
import { badge, barDate, coin, esc, price, shell, table, wib, type Tone } from './ui.js';
import { renderTrending, watchedPairs, type TrendingFile } from './trending.js';
import type { PaperState, TickReport } from './state.js';

/**
 * Daily candlestick charts for the momentum-vote lane, with the strategy's own signals drawn on them: the BTC
 * regime (buys allowed only while BTC closes above its 50- and 200-day averages), the vote count per bar (setup =
 * at least 3 of 6 momentum conditions), the paper account's real buy/sell fills and the trailing stop of every open
 * position. The daemon builds the data after each vote tick (it has the bars); the dashboard only renders it.
 * Spot account: a sell marker means "exit a held coin", never a short.
 */

const DAY = 86_400_000;
const r6 = (v: number | undefined): number | null => (v !== undefined && Number.isFinite(v) ? Number(v.toPrecision(6)) : null);

export interface ChartSeries {
  symbol: string;
  /** benchmark = BTC (regime), held = open position, universe = liquid top 10, watch = always charted, never traded. */
  role: 'benchmark' | 'held' | 'universe' | 'watch';
  t: number[];
  o: number[];
  h: number[];
  l: number[];
  c: number[];
  /** Momentum votes (0-6) per bar, as the strategy counts them. */
  votes: number[];
  /** Overlays: sma20 + bbUpper for alts (two of the six votes), sma50 + sma200 for the benchmark (the regime). */
  lines: Record<string, (number | null)[]>;
  /** Trailing stop (highest close since entry - 3 ATR) of an open paper position, null before its entry bar. */
  trail: (number | null)[] | null;
}

export interface VoteCharts {
  version: 1;
  builtAt: number;
  /** Newest bar shown (open time, UTC). */
  asOf: number;
  /** BTC above SMA50 and SMA200 at each benchmark bar's close (buys allowed). */
  regime: { t: number; on: boolean }[];
  pairs: ChartSeries[];
}

/** Latest report of the lane that carries the vote table (a full decision when there is one). */
export function lastVoteReport(st: PaperState | null): TickReport | null {
  const rs = (st?.reports ?? []).filter((r) => r.vote);
  return [...rs].reverse().find((r) => !r.skipped) ?? rs[rs.length - 1] ?? null;
}

const entryBarOf = (v: string | undefined): number | null => {
  const e = Number((v ?? '').split('|')[1]);
  return Number.isFinite(e) && e > 0 ? e : null;
};

/**
 * Chart data for the benchmark, every open position and the latest liquid universe, last `days` bars each.
 * Indicators are computed on the full history the caller passes (the lane loads ~340 days) so the warm-up matches
 * the strategy; only the tail is kept to keep the file small.
 */
export function buildVoteCharts(bars: ReadonlyMap<string, readonly VoteBar[]>, st: PaperState | null, now: number, days = 120, benchmark = 'btc_idr', watch: readonly string[] = []): VoteCharts {
  const rep = lastVoteReport(st);
  const held = Object.keys(st?.stops ?? {});
  const order: [string, ChartSeries['role']][] = [
    [benchmark, 'benchmark'],
    ...held.map((s) => [s, 'held'] as [string, ChartSeries['role']]),
    ...(rep?.vote?.universe ?? []).map((u) => [u.symbol, 'universe'] as [string, ChartSeries['role']]),
    ...watch.map((s) => [s, 'watch'] as [string, ChartSeries['role']]),
  ];
  const seen = new Set<string>();
  const pairs: ChartSeries[] = [];
  let regime: VoteCharts['regime'] = [];
  for (const [sym, role] of order) {
    if (seen.has(sym)) continue;
    seen.add(sym);
    const b = bars.get(sym);
    if (!b?.length) continue;
    const ind = voteIndicators(b);
    const c = ind.close;
    const from = Math.max(0, b.length - days);
    const keep = <T>(a: readonly T[]): T[] => a.slice(from);
    const lines: ChartSeries['lines'] = {};
    if (role === 'benchmark') {
      const s50 = smaArr(c, 50);
      const s200 = smaArr(c, 200);
      lines.sma50 = keep(s50).map(r6);
      lines.sma200 = keep(s200).map(r6);
      regime = keep(b.map((x, i) => ({ t: x.time, on: c[i]! > s50[i]! && c[i]! > s200[i]! })));
    } else {
      const s20 = smaArr(c, 20);
      const up = c.map((_, i) => {
        if (i < 19) return NaN;
        let q = 0;
        for (let j = i - 19; j <= i; j++) q += (c[j]! - s20[i]!) ** 2;
        return s20[i]! + 2 * Math.sqrt(q / 20); // population sd, as in the vote
      });
      lines.sma20 = keep(s20).map(r6);
      lines.bbUpper = keep(up).map(r6);
    }
    let trail: ChartSeries['trail'] = null;
    const entry = entryBarOf(st?.stops[sym]);
    if (entry !== null) {
      // Same walk as decideVote: highest close since the entry bar minus trailAtrMult x ATR of each bar.
      let hc = -Infinity;
      const tr = b.map((x, i) => {
        if (x.time < entry) return null;
        hc = Math.max(hc, c[i]!);
        return r6(hc - VOTE_DEFAULTS.trailAtrMult * ind.atr[i]!);
      });
      trail = keep(tr);
    }
    pairs.push({
      symbol: sym,
      role: sym === benchmark ? 'benchmark' : role,
      t: keep(b.map((x) => x.time)),
      o: keep(b.map((x) => r6(x.open) ?? 0)),
      h: keep(b.map((x) => r6(x.high) ?? 0)),
      l: keep(b.map((x) => r6(x.low) ?? 0)),
      c: keep(c.map((x) => r6(x) ?? 0)),
      votes: keep(ind.votes),
      lines,
      trail,
    });
  }
  const bench = bars.get(benchmark);
  return { version: 1, builtAt: now, asOf: bench?.[bench.length - 1]?.time ?? NaN, regime, pairs };
}

// ---------------------------------------------------------------- rendering

const day = (ms: number): string => barDate(new Date(ms).toISOString().slice(0, 10));
const pairName = (s: string): string => coin(s);

/** Compact IDR price for axis labels: 1,52 M (miliar), 845,3 jt, 12,4 rb, 0,0153. */
export function fmtPrice(v: number): string {
  const a = Math.abs(v);
  const f = (x: number, d: number): string => x.toLocaleString('id-ID', { minimumFractionDigits: d, maximumFractionDigits: d });
  if (a >= 1e9) return `${f(v / 1e9, a >= 1e10 ? 1 : 2)} M`;
  if (a >= 1e6) return `${f(v / 1e6, a >= 1e7 ? 1 : 2)} jt`;
  if (a >= 1e4) return `${f(v / 1e3, 1)} rb`;
  if (a >= 100) return Math.round(v).toLocaleString('id-ID');
  return Number(v.toPrecision(3)).toLocaleString('id-ID', { maximumFractionDigits: 8 });
}
const full = (v: number): string => price(v);

export interface PairStatus {
  label: string;
  kind: Tone;
  detail: string;
}

/** What the strategy says about one pair on the latest decision, in plain words. */
export function pairStatus(p: ChartSeries, st: PaperState | null, rep: TickReport | null): PairStatus {
  const votes = p.votes[p.votes.length - 1] ?? 0;
  const acts = (rep?.actions ?? []).filter((a) => a.symbol === p.symbol);
  const sell = acts.find((a) => a.action === 'sell');
  if (sell) return { label: 'Jual', kind: 'bad', detail: `Order jual dipasang: ${sell.reason === 'trail_stop' ? 'harga tutup di bawah batas jual' : sell.reason === 'max_hold' ? 'sudah dipegang 60 hari' : sell.reason}.` };
  const buy = acts.find((a) => a.action === 'buy');
  if (buy) return { label: 'Beli', kind: 'good', detail: `Order beli dipasang (${votes} dari 6 sinyal).` };
  const trail = p.trail ? p.trail[p.trail.length - 1] : null;
  if (st?.stops[p.symbol] !== undefined) return { label: 'Dipegang', kind: 'good', detail: trail ? `Dijual bila harga tutup harian di bawah ${full(trail)}.` : 'Baru dibeli; batas jual dihitung setelah candle pertama ditutup.' };
  if (p.role === 'watch') {
    return { label: 'Dipantau', kind: 'plain', detail: `${votes} dari 6 sinyal momentum. Hanya dipantau: strategi tidak membelinya karena likuiditasnya jauh di bawah 10 koin teratas dan spread-nya lebar.` };
  }
  if (p.role === 'benchmark') {
    const on = rep?.tradeable ?? null;
    return on === null
      ? { label: 'Belum ada', kind: 'plain', detail: 'Belum ada keputusan.' }
      : on
        ? { label: 'Tren naik', kind: 'good', detail: 'BTC di atas rata-rata 50 dan 200 hari: strategi boleh membeli.' }
        : { label: 'Tren turun', kind: 'warn', detail: 'BTC di bawah rata-rata 50 atau 200 hari: tidak ada pembelian baru, modal tetap tunai.' };
  }
  const row = rep?.vote?.universe.find((u) => u.symbol === p.symbol);
  if (votes < 3) return { label: 'Tidak ada sinyal', kind: 'plain', detail: `${votes} dari 6 sinyal momentum (perlu minimal 3).` };
  if (rep?.tradeable === false) return { label: 'Siap, menunggu', kind: 'warn', detail: `${votes} dari 6 sinyal, tapi tren BTC turun, jadi belum dibeli.` };
  if (row?.crowded) return { label: 'Dilewati', kind: 'warn', detail: `${votes} dari 6 sinyal, tapi funding futures-nya terlalu ramai (sepertiga teratas).` };
  if (row?.surging) return { label: 'Dilewati', kind: 'warn', detail: `${votes} dari 6 sinyal, tapi volume Binance-nya sedang melonjak (sepertiga teratas).` };
  const other = acts.find((a) => a.action.startsWith('buy_'));
  if (other) return { label: 'Tidak dibeli', kind: 'warn', detail: `${votes} dari 6 sinyal, tidak dibeli: ${other.reason}.` };
  return { label: 'Siap', kind: 'warn', detail: `${votes} dari 6 sinyal; tidak dibeli pada keputusan terakhir (slot penuh, batas risiko, atau di luar 10 koin paling likuid).` };
}

const W = 960;
const PL = 8;
const PR = 74;
const PT = 10;
const PH = 250;
const VY = PT + PH + 10;
const VH = 12;
const H = VY + VH + 22;

/** One SVG candlestick chart. Pure string building; tooltips use native <title> (no script). */
export function svgCandles(p: ChartSeries, regime: VoteCharts['regime'], fills: readonly Fill[]): string {
  const n = p.t.length;
  if (n === 0) return '';
  const step = (W - PL - PR) / n;
  const bw = Math.max(1, Math.min(9, step * 0.64));
  const X = (i: number): number => PL + step * (i + 0.5);
  // Scale on candle bodies and lines; wicks may widen it by at most 35% of that range, so one stray print
  // (an IDR pair trading once at 100x its price) does not flatten the chart. Clipped wicks end at the edge;
  // the tooltip keeps the real high and low.
  const core: number[] = [...p.o, ...p.c];
  for (const k of Object.keys(p.lines)) for (const v of p.lines[k]!) if (v !== null) core.push(v);
  for (const v of p.trail ?? []) if (v !== null) core.push(v);
  let lo = Math.min(...core);
  let hi = Math.max(...core);
  const span0 = hi > lo ? hi - lo : Math.abs(hi) * 0.02 + 1e-9;
  lo = Math.min(lo, Math.max(Math.min(...p.l), lo - span0 * 0.35));
  hi = Math.max(hi, Math.min(Math.max(...p.h), hi + span0 * 0.35));
  if (!(hi > lo)) {
    hi = lo * 1.01 + 1e-9;
    lo = lo * 0.99;
  }
  const pad = (hi - lo) * 0.06;
  lo = Math.max(lo - pad, lo >= 0 ? 0 : -Infinity);
  hi += pad;
  const Y = (v: number): number => Math.min(PT + PH, Math.max(PT, PT + PH - ((v - lo) / (hi - lo)) * PH));
  const f1 = (v: number): string => v.toFixed(1);
  const out: string[] = [];
  // regime shading (benchmark timeline mapped by bar time)
  const on = new Map(regime.map((r) => [r.t, r.on]));
  for (let i = 0; i < n; ) {
    if (!on.get(p.t[i]!)) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < n && on.get(p.t[j + 1]!)) j++;
    out.push(`<rect class="reg" x="${f1(X(i) - step / 2)}" y="${PT}" width="${f1(step * (j - i + 1))}" height="${PH}"/>`);
    i = j + 1;
  }
  // grid + price labels
  for (let g = 0; g <= 4; g++) {
    const v = lo + ((hi - lo) * g) / 4;
    const y = Y(v);
    out.push(`<line class="grid" x1="${PL}" x2="${W - PR}" y1="${f1(y)}" y2="${f1(y)}"/><text class="ax" x="${W - PR + 6}" y="${f1(y + 4)}">${esc(fmtPrice(v))}</text>`);
  }
  // month labels
  let lastM = -1;
  for (let i = 0; i < n; i++) {
    const d = new Date(p.t[i]!);
    if (d.getUTCMonth() !== lastM) {
      if (lastM !== -1) out.push(`<text class="ax" x="${f1(X(i))}" y="${H - 4}">${d.toLocaleString('id-ID', { month: 'short', timeZone: 'UTC' })}${d.getUTCMonth() === 0 ? ` ${d.getUTCFullYear()}` : ''}</text>`);
      lastM = d.getUTCMonth();
    }
  }
  // overlays
  for (const [k, arr] of Object.entries(p.lines)) {
    const pts = arr.map((v, i) => (v === null ? null : `${f1(X(i))},${f1(Y(v))}`)).filter((x): x is string => x !== null);
    if (pts.length > 1) out.push(`<polyline class="ov ${k}" points="${pts.join(' ')}"/>`);
  }
  if (p.trail) {
    const pts = p.trail.map((v, i) => (v === null ? null : `${f1(X(i))},${f1(Y(v))}`)).filter((x): x is string => x !== null);
    if (pts.length) out.push(`<polyline class="trail" points="${pts.join(' ')}"/>`);
  }
  // candles: one path per colour
  let up = '';
  let dn = '';
  for (let i = 0; i < n; i++) {
    const x = X(i);
    const yo = Y(p.o[i]!);
    const yc = Y(p.c[i]!);
    const top = Math.min(yo, yc);
    const hgt = Math.max(1, Math.abs(yc - yo));
    const seg = `M${f1(x)} ${f1(Y(p.h[i]!))}V${f1(Y(p.l[i]!))}M${f1(x - bw / 2)} ${f1(top)}h${f1(bw)}v${f1(hgt)}h${f1(-bw)}Z`;
    if (p.c[i]! >= p.o[i]!) up += seg;
    else dn += seg;
  }
  out.push(`<path class="cu" d="${up}"/><path class="cd" d="${dn}"/>`);
  // vote strip
  for (let i = 0; i < n; i++) {
    const v = p.votes[i] ?? 0;
    out.push(`<rect class="vs${v >= 3 ? ' hit' : ''}" x="${f1(X(i) - step / 2 + 0.5)}" y="${VY}" width="${f1(Math.max(0.5, step - 1))}" height="${VH}" opacity="${(0.15 + (0.85 * v) / 6).toFixed(2)}"/>`);
  }
  out.push(`<text class="ax" x="${W - PR + 6}" y="${VY + 10}">sinyal</text>`);
  // hover targets with the bar's numbers
  for (let i = 0; i < n; i++) {
    const tip = `${day(p.t[i]!)}\nBuka ${full(p.o[i]!)}, tertinggi ${full(p.h[i]!)}, terendah ${full(p.l[i]!)}, tutup ${full(p.c[i]!)}\nSinyal momentum ${p.votes[i] ?? 0} dari 6${on.get(p.t[i]!) ? ', tren BTC naik' : ''}${p.trail?.[i] != null ? `\nBatas jual ${full(p.trail[i]!)}` : ''}`;
    out.push(`<rect class="hov" x="${f1(X(i) - step / 2)}" y="${PT}" width="${f1(step)}" height="${VY + VH - PT}"><title>${esc(tip)}</title></rect>`);
  }
  // paper fills: ▲ under the bar's low (buy), ▼ over its high (sell)
  for (const fl of fills) {
    if (fl.symbol !== p.symbol) continue;
    const i = p.t.findIndex((t) => fl.at >= t && fl.at < t + DAY);
    if (i < 0) continue;
    const x = X(i);
    const tip = `${fl.side === 'buy' ? 'Beli' : 'Jual'} ${fl.qty.toLocaleString('id-ID', { maximumFractionDigits: 8 })} pada ${full(fl.price)}, ${day(fl.at)}${fl.side === 'sell' ? `, laba-rugi ${full(fl.pnlIdr)}` : ''}`;
    if (fl.side === 'buy') {
      const y = Math.min(PT + PH - 2, Y(p.l[i]!) + 6);
      out.push(`<path class="mb" d="M${f1(x)} ${f1(y)}l6 10h-12Z"><title>${esc(tip)}</title></path>`);
    } else {
      const y = Math.max(PT + 2, Y(p.h[i]!) - 6);
      out.push(`<path class="ms" d="M${f1(x)} ${f1(y)}l6 -10h-12Z"><title>${esc(tip)}</title></path>`);
    }
  }
  const last = p.c[n - 1]!;
  const label = `Candle harian ${pairName(p.symbol)}, ${n} hari sampai ${day(p.t[n - 1]!)}, penutupan terakhir ${full(last)}, ${p.votes[n - 1] ?? 0} dari 6 sinyal momentum`;
  return `<svg class="cs" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}" preserveAspectRatio="xMidYMid meet">${out.join('')}</svg>`;
}

const CHART_CSS = `
.cs{width:100%;height:auto;display:block;margin-top:6px}.cs .reg{fill:color-mix(in srgb,var(--up) 11%,transparent)}
.cs .grid{stroke:var(--rule);stroke-width:1}.cs .ax{font:12px var(--font);fill:var(--pencil)}
.cs .cu{fill:var(--up);stroke:var(--up);stroke-width:1}.cs .cd{fill:var(--down);stroke:var(--down);stroke-width:1}
.cs .ov{fill:none;stroke-width:1.6}.cs .sma20{stroke:var(--accent)}.cs .bbUpper{stroke:var(--pencil);stroke-dasharray:3 3}
.cs .sma50{stroke:#c98200}.cs .sma200{stroke:#7c5ce0}.cs .trail{fill:none;stroke:var(--down);stroke-width:2;stroke-dasharray:6 4}
.cs .vs{fill:var(--pencil)}.cs .vs.hit{fill:var(--accent)}.cs .hov{fill:transparent}.cs .hov:hover{fill:color-mix(in srgb,var(--ink) 7%,transparent)}
.cs .mb{fill:var(--up);stroke:var(--sheet);stroke-width:1.5}.cs .ms{fill:var(--down);stroke:var(--sheet);stroke-width:1.5}
.key{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:6px 22px;margin:10px 0 0;padding:0;list-style:none;font-size:14px}
.key i{display:inline-block;width:20px;height:11px;margin-right:8px;vertical-align:middle;border-radius:2px}
.key .bg{background:color-mix(in srgb,var(--up) 22%,transparent)}.key .hit{background:var(--accent)}.key .tr{height:0;border-top:2px dashed var(--down);border-radius:0}
.key .m20{height:0;border-top:2px solid var(--accent);border-radius:0}.key .bb{height:0;border-top:2px dashed var(--pencil);border-radius:0}
.key .m50{height:0;border-top:2px solid #c98200;border-radius:0}.key .m200{height:0;border-top:2px solid #7c5ce0;border-radius:0}
.jump{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:12px;font-size:14px}
.ch h2{display:flex;flex-wrap:wrap;gap:10px;align-items:center}.ch .lede{margin-bottom:4px}
/* phones: keep labels readable with a minimum chart width; the RTL scroll box opens at the newest candles */
@media(max-width:700px){.cwrap{overflow-x:auto;direction:rtl}.cwrap .cs{min-width:760px;direction:ltr}}
`;

/** Full page: legend, summary table and one chart per pair. Static (no script); the data changes once a day. */
export function renderChartsPage(c: VoteCharts | null, st: PaperState | null, now: number, trend: TrendingFile | null = null): string {
  const rep = lastVoteReport(st);
  const fills = st ? buildFills(st).fills : [];
  let body: string;
  if (!c || c.pairs.length === 0) {
    body = `<section class="hero"><p class="state">Grafik belum tersedia</p><p class="why">Grafik dibuat setiap hari setelah Strategi Vote memutuskan, sekitar 07.45 WIB. Buka lagi halaman ini setelah itu.</p></section>`;
  } else {
    const st2 = c.pairs.map((p) => ({ p, s: pairStatus(p, st, rep) }));
    const rows = st2.map(({ p, s }) => [
      `<a href="#${esc(p.symbol)}">${esc(pairName(p.symbol))}</a>${p.role === 'benchmark' ? ' <span class="empty">(penentu tren)</span>' : p.role === 'watch' ? ' <span class="empty">(dipantau)</span>' : ''}`,
      badge(s.label, s.kind),
      `${p.votes[p.votes.length - 1] ?? 0} dari 6`,
      full(p.c[p.c.length - 1] ?? 0),
      esc(s.detail),
    ]);
    const bench = st2.find((x) => x.p.role === 'benchmark');
    const liquid = st2.filter((x) => x.p.role === 'universe' || x.p.role === 'held');
    const setups = liquid.filter((x) => (x.p.votes[x.p.votes.length - 1] ?? 0) >= 3).length;
    const held = Object.keys(st?.stops ?? {}).length;
    const headline = held > 0 ? `${held} koin dipegang` : bench?.s.kind === 'good' ? 'Tren BTC naik, boleh membeli' : 'Tren BTC turun, belum membeli';
    const charts = st2
      .map(({ p, s }) => `<section class="ch" id="${esc(p.symbol)}"><h2>${esc(pairName(p.symbol))} ${badge(s.label, s.kind)}</h2><p class="lede">${esc(s.detail)}</p><div class="cwrap">${svgCandles(p, c.regime, fills)}</div></section>`)
      .join('');
    body = `<section class="hero"><p class="state ${held > 0 || bench?.s.kind === 'good' ? 'in' : 'warn'}">${esc(headline)}</p>
<p class="why">Sinyal Strategi Vote pada penutupan ${esc(day(c.asOf))}: ${setups} dari ${liquid.length} koin likuid punya minimal 3 dari 6 sinyal momentum.</p>
<p class="meta">Akun spot: tanda jual berarti menjual koin yang sedang dipegang, bukan short. Sinyal ini dari strategi simulasi yang lolos uji historis; bukan saran investasi, dan hasil masa lalu tidak menjamin hasil berikutnya.</p></section>
<section><h2>Ringkasan sinyal</h2>${table([{ label: 'Koin' }, { label: 'Status' }, { label: 'Sinyal', num: true }, { label: 'Harga tutup', num: true }, { label: 'Keterangan' }], rows)}</section>
<section><h2>Cara membaca grafik</h2><ul class="key">
<li><i class="bg"></i>Latar hijau: tren BTC naik, strategi boleh membeli</li>
<li><i class="hit"></i>Kotak di bawah candle: makin terang makin banyak sinyal; biru = minimal 3</li>
<li><span class="up">▲</span>&nbsp;beli dan <span class="down">▼</span>&nbsp;jual di akun simulasi</li>
<li><i class="tr"></i>Batas jual (trailing stop) posisi yang dipegang</li>
<li><i class="m20"></i>Rata-rata 20 hari, <i class="bb"></i>pita Bollinger atas</li>
<li><i class="m50"></i>BTC rata-rata 50 hari, <i class="m200"></i>200 hari</li>
</ul><p class="note">Di komputer, arahkan kursor ke candle untuk melihat harganya. Di HP, geser grafik ke kiri untuk melihat hari-hari sebelumnya.</p>
<nav class="jump" aria-label="Lompat ke grafik">${c.pairs.map((p) => `<a href="#${esc(p.symbol)}">${esc(pairName(p.symbol))}</a>`).join('')}</nav></section>
${charts}`;
  }
  body += renderTrending(trend, watchedPairs(c));
  body += `<footer>Grafik Strategi Vote: ${c ? `dibuat ${esc(wib(c.builtAt))}` : 'belum dibuat'}. Halaman dibuat ${esc(wib(now))}.</footer>`;
  return shell({ title: 'Grafik', page: 'charts', body, extraCss: CHART_CSS });
}
