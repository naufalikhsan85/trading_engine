import { smaArr, voteIndicators, VOTE_DEFAULTS, type VoteBar } from '@algo/strategy';
import { buildFills, type Fill } from './panels.js';
import { CSS, LANES, type Lane } from './dashboard.js';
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
  role: 'benchmark' | 'held' | 'universe';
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
export function buildVoteCharts(bars: ReadonlyMap<string, readonly VoteBar[]>, st: PaperState | null, now: number, days = 120, benchmark = 'btc_idr'): VoteCharts {
  const rep = lastVoteReport(st);
  const held = Object.keys(st?.stops ?? {});
  const order: [string, ChartSeries['role']][] = [[benchmark, 'benchmark'], ...held.map((s) => [s, 'held'] as [string, ChartSeries['role']]), ...(rep?.vote?.universe ?? []).map((u) => [u.symbol, 'universe'] as [string, ChartSeries['role']])];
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

const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] as string);
const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const pill = (t: string, k: 'good' | 'bad' | 'warn' | 'neutral'): string => `<span class="pill ${k}">${esc(t)}</span>`;
const pairName = (s: string): string => s.replace('_', '/').toUpperCase();

/** Compact IDR price: 1.52B, 845.3M, 12.4K, 0.0153. */
export function fmtPrice(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e9) return `${(v / 1e9).toFixed(a >= 1e10 ? 1 : 2)}B`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(a >= 1e7 ? 1 : 2)}M`;
  if (a >= 1e4) return `${(v / 1e3).toFixed(1)}K`;
  if (a >= 100) return v.toFixed(0);
  return Number(v.toPrecision(3)).toString();
}
const full = (v: number): string => (Math.abs(v) >= 100 ? `Rp${Math.round(v).toLocaleString('id-ID')}` : `Rp${Number(v.toPrecision(4))}`);

export interface PairStatus {
  label: string;
  kind: 'good' | 'bad' | 'warn' | 'neutral';
  detail: string;
}

/** What the strategy says about one pair on the latest decision, in plain words. */
export function pairStatus(p: ChartSeries, st: PaperState | null, rep: TickReport | null): PairStatus {
  const votes = p.votes[p.votes.length - 1] ?? 0;
  const acts = (rep?.actions ?? []).filter((a) => a.symbol === p.symbol);
  const sell = acts.find((a) => a.action === 'sell');
  if (sell) return { label: 'SELL', kind: 'bad', detail: `exit order placed (${sell.reason === 'trail_stop' ? 'closed below the trailing stop' : sell.reason === 'max_hold' ? '60-day holding limit' : sell.reason})` };
  const buy = acts.find((a) => a.action === 'buy');
  if (buy) return { label: 'BUY', kind: 'good', detail: `buy order placed: ${buy.reason}` };
  const trail = p.trail ? p.trail[p.trail.length - 1] : null;
  if (st?.stops[p.symbol] !== undefined) return { label: 'HOLD', kind: 'good', detail: trail ? `open position; exit if a daily close is below ${full(trail)}` : 'open position (entry bar not closed yet)' };
  if (p.role === 'benchmark') {
    const on = rep?.tradeable ?? null;
    return on === null ? { label: 'n/a', kind: 'neutral', detail: 'no decision yet' } : on ? { label: 'REGIME ON', kind: 'good', detail: 'BTC above its 50- and 200-day averages: buys allowed' } : { label: 'REGIME OFF', kind: 'warn', detail: 'BTC below its 50- or 200-day average: no new buys, cash is held' };
  }
  const row = rep?.vote?.universe.find((u) => u.symbol === p.symbol);
  if (votes < 3) return { label: 'NO SIGNAL', kind: 'neutral', detail: `${votes}/6 momentum votes (needs 3)` };
  if (rep?.tradeable === false) return { label: 'SETUP · WAIT', kind: 'warn', detail: `${votes}/6 votes, but BTC regime is off: no buy` };
  if (row?.crowded) return { label: 'SETUP · SKIP', kind: 'warn', detail: `${votes}/6 votes, but futures funding is in the crowded top third` };
  if (row?.surging) return { label: 'SETUP · SKIP', kind: 'warn', detail: `${votes}/6 votes, but Binance volume is surging (top third)` };
  const other = acts.find((a) => a.action.startsWith('buy_'));
  if (other) return { label: 'SETUP · NO BUY', kind: 'warn', detail: `${votes}/6 votes; not bought: ${other.reason}` };
  return { label: 'SETUP', kind: 'warn', detail: `${votes}/6 votes; no buy on the last decision (slots, limits or not in the top 10 by liquidity)` };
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
  const vals: number[] = [...p.h, ...p.l];
  for (const k of Object.keys(p.lines)) for (const v of p.lines[k]!) if (v !== null) vals.push(v);
  for (const v of p.trail ?? []) if (v !== null) vals.push(v);
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  if (!(hi > lo)) {
    hi = lo * 1.01 + 1e-9;
    lo = lo * 0.99;
  }
  const pad = (hi - lo) * 0.06;
  lo -= pad;
  hi += pad;
  const Y = (v: number): number => PT + PH - ((v - lo) / (hi - lo)) * PH;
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
      if (lastM !== -1) out.push(`<text class="ax" x="${f1(X(i))}" y="${H - 4}">${d.toLocaleString('en', { month: 'short', timeZone: 'UTC' })}${d.getUTCMonth() === 0 ? ` ${d.getUTCFullYear()}` : ''}</text>`);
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
  out.push(`<text class="ax" x="${W - PR + 6}" y="${VY + 10}">votes</text>`);
  // hover targets with the bar's numbers
  for (let i = 0; i < n; i++) {
    const tip = `${day(p.t[i]!)}  O ${full(p.o[i]!)}  H ${full(p.h[i]!)}  L ${full(p.l[i]!)}  C ${full(p.c[i]!)}  · votes ${p.votes[i] ?? 0}/6${on.get(p.t[i]!) ? ' · BTC regime on' : ''}${p.trail?.[i] != null ? ` · stop ${full(p.trail[i]!)}` : ''}`;
    out.push(`<rect class="hov" x="${f1(X(i) - step / 2)}" y="${PT}" width="${f1(step)}" height="${VY + VH - PT}"><title>${esc(tip)}</title></rect>`);
  }
  // paper fills: ▲ under the bar's low (buy), ▼ over its high (sell)
  for (const fl of fills) {
    if (fl.symbol !== p.symbol) continue;
    const i = p.t.findIndex((t) => fl.at >= t && fl.at < t + DAY);
    if (i < 0) continue;
    const x = X(i);
    const tip = `${fl.side === 'buy' ? 'BUY' : 'SELL'} ${fl.qty} @ ${full(fl.price)} on ${day(fl.at)}${fl.side === 'sell' ? ` · P&L ${full(fl.pnlIdr)}` : ''}`;
    if (fl.side === 'buy') {
      const y = Math.min(PT + PH - 2, Y(p.l[i]!) + 6);
      out.push(`<path class="mb" d="M${f1(x)} ${f1(y)}l6 10h-12Z"><title>${esc(tip)}</title></path>`);
    } else {
      const y = Math.max(PT + 2, Y(p.h[i]!) - 6);
      out.push(`<path class="ms" d="M${f1(x)} ${f1(y)}l6 -10h-12Z"><title>${esc(tip)}</title></path>`);
    }
  }
  const last = p.c[n - 1]!;
  const label = `${pairName(p.symbol)} daily candles, ${n} days to ${day(p.t[n - 1]!)}, last close ${full(last)}, ${p.votes[n - 1] ?? 0} of 6 momentum votes`;
  return `<svg class="cs" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}" preserveAspectRatio="xMidYMid meet">${out.join('')}</svg>`;
}

const CHART_CSS = `
.cs{width:100%;height:auto;display:block}.cs .reg{fill:color-mix(in srgb,var(--good) 10%,transparent)}
.cs .grid{stroke:var(--line);stroke-width:1}.cs .ax{font:11px var(--mono);fill:var(--muted)}
.cs .cu{fill:var(--good);stroke:var(--good);stroke-width:1}.cs .cd{fill:var(--crit);stroke:var(--crit);stroke-width:1}
.cs .ov{fill:none;stroke-width:1.5}.cs .sma20{stroke:var(--accent)}.cs .bbUpper{stroke:var(--muted);stroke-dasharray:3 3}
.cs .sma50{stroke:#d28a00}.cs .sma200{stroke:#8a5cf6}.cs .trail{fill:none;stroke:var(--crit);stroke-width:2;stroke-dasharray:6 4}
.cs .vs{fill:var(--muted)}.cs .vs.hit{fill:var(--accent)}.cs .hov{fill:transparent}.cs .hov:hover{fill:color-mix(in srgb,var(--ink) 7%,transparent)}
.cs .mb{fill:var(--good);stroke:var(--card);stroke-width:1.5}.cs .ms{fill:var(--crit);stroke:var(--card);stroke-width:1.5}
.legend{display:flex;flex-wrap:wrap;gap:6px 18px;margin:0;padding:0;list-style:none;font-size:13px;color:var(--muted)}
.legend i{display:inline-block;width:18px;height:10px;margin-right:6px;vertical-align:middle;border-radius:2px}
.jump{display:flex;flex-wrap:wrap;gap:6px}.jump a{font:500 13px var(--mono);padding:3px 10px;border:1px solid var(--line);border-radius:999px;color:var(--ink);text-decoration:none}
/* phones: keep labels readable by giving the chart a minimum width; RTL scroll container opens at the newest candles */
@media(max-width:700px){.cwrap{overflow-x:auto;direction:rtl}.cwrap .cs{min-width:760px;direction:ltr}}
.ch h3{margin:0;font-size:16px;display:flex;flex-wrap:wrap;gap:8px;align-items:center}.ch p{margin:4px 0 10px;color:var(--muted);font-size:13px}
`;

/** Full page: legend, summary table and one chart per pair. Static (no script); the data changes once a day. */
export function renderChartsPage(c: VoteCharts | null, st: PaperState | null, now: number): string {
  const nav = `<nav class="lanes" aria-label="Pages">${(Object.keys(LANES) as Lane[]).map((k) => `<a href="${k === 'v2' ? '/' : `/?lane=${k}`}">${esc(LANES[k].name)}</a>`).join('')}<a href="/charts" aria-current="page">Charts</a></nav>`;
  const rep = lastVoteReport(st);
  const fills = st ? buildFills(st).fills : [];
  let body: string;
  if (!c || c.pairs.length === 0) {
    body = `<section class="card"><p>No chart data yet. The paper daemon writes it after the momentum-vote lane's daily decision (from 00:45 UTC / 07:45 WIB).</p></section>`;
  } else {
    const st2 = c.pairs.map((p) => ({ p, s: pairStatus(p, st, rep) }));
    const rows = st2
      .map(({ p, s }) => `<tr><td><a href="#${esc(p.symbol)}">${esc(pairName(p.symbol))}</a>${p.role === 'benchmark' ? ' <span class="muted">(regime)</span>' : ''}</td><td>${pill(s.label, s.kind)}</td><td class="n">${p.votes[p.votes.length - 1] ?? 0}/6</td><td class="n">${esc(full(p.c[p.c.length - 1] ?? 0))}</td><td>${esc(s.detail)}</td></tr>`)
      .join('');
    const charts = st2
      .map(({ p, s }) => `<section class="card ch" id="${esc(p.symbol)}"><h3>${esc(pairName(p.symbol))} ${pill(s.label, s.kind)}</h3><p>${esc(s.detail)}</p><div class="cwrap">${svgCandles(p, c.regime, fills)}</div></section>`)
      .join('');
    body = `<section class="card"><h2>How to read</h2><ul class="legend">
<li><i style="background:color-mix(in srgb,var(--good) 25%,transparent)"></i>green background: BTC above its 50- and 200-day averages, buys allowed</li>
<li><i style="background:var(--accent)"></i>votes strip: bright = at least 3 of 6 momentum conditions (setup)</li>
<li><span class="up">▲</span> paper buy · <span class="down">▼</span> paper sell</li>
<li><i style="background:var(--crit);height:3px"></i>trailing stop of an open position</li>
<li><i style="background:var(--accent);height:3px"></i>20-day average · <i style="background:var(--muted);height:3px"></i>Bollinger upper band</li>
<li><i style="background:#d28a00;height:3px"></i>BTC 50-day · <i style="background:#8a5cf6;height:3px"></i>BTC 200-day average</li>
</ul><p class="hint">Spot account only: a sell signal means "exit a coin that is held", not a short. Signals come from the paper strategy that passed the backtest; they are not advice, and past results do not guarantee future ones. Hover a candle for its prices.</p></section>
<section class="card"><h2>Signals on ${esc(day(c.asOf))} (daily close, UTC)</h2><div class="scroll"><table><thead><tr><th>Pair</th><th>Status</th><th class="n">Votes</th><th class="n">Close</th><th>Why</th></tr></thead><tbody>${rows}</tbody></table></div>
<div class="jump" style="margin-top:10px">${c.pairs.map((p) => `<a href="#${esc(p.symbol)}">${esc(pairName(p.symbol))}</a>`).join('')}</div></section>
${charts}`;
  }
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Signal charts · Indodax Paper Monitor</title>
<style>${CSS}${CHART_CSS}</style>
</head>
<body>
<main>
<header class="top"><h1>Indodax Paper Monitor · Charts</h1>${nav}<span class="tag">PAPER</span></header>
${body}
<footer>Momentum-vote lane · charts built ${c ? esc(new Date(c.builtAt).toISOString().slice(0, 16).replace('T', ' ')) : '-'} UTC · page ${esc(new Date(now).toISOString().slice(0, 16).replace('T', ' '))} UTC</footer>
</main>
</body>
</html>
`;
}
