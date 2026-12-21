import type { Bar } from './v2.js';

/**
 * "Momentum vote" (research 2026-12-10, point-in-time universe, see memory notes):
 *   regime   BTC/IDR close > SMA50 AND > SMA200 on the decision bar
 *   universe top-N Indodax IDR pairs by 30-day average turnover (close x volume) on the decision bar
 *   entry    >= minVotes of {RSI14 > 60, close > highest high of previous 20 bars, close > SMA20, MACD > signal,
 *            close > upper Bollinger(20, 2), close > close 12 bars ago}
 *   filters  skip a pair in the top tercile (within the top-30 liquid pairs) of Binance perp funding (14d average:
 *            crowded longs) or of Binance spot quote-volume surge (7d / 90d: attention spike)
 *   exit     close < highest close since entry - 3 x ATR14 (chandelier on close), or after 60 bars
 *   size     equity x min(0.3% / (2 x ATR / close), 5%) per position, at most 10 positions
 * Decisions use FINALIZED daily bars only; orders go out at the next open (the live tick right after the close).
 * Indicator definitions copy the research code exactly (SMA-seeded EMA/Wilder smoothing, population st.dev.).
 */
export interface VoteBar extends Bar {
  /** Base-asset volume of the bar; turnover = close x volume (IDR). */
  volume: number;
}

export interface VoteParams {
  topN: number;
  filterUniverse: number;
  minVotes: number;
  /** A pair needs this many bars (after the listing trim) to be ranked. */
  minHistoryBars: number;
  /** Bars dropped from the start of a series that was listed inside the data window (listing mania). */
  listingTrimBars: number;
  trailAtrMult: number;
  maxHoldBars: number;
  riskPct: number;
  riskAtrMult: number;
  capPct: number;
  minPosPct: number;
  slots: number;
  fundingDays: number;
  surgeShortDays: number;
  surgeLongDays: number;
  /** Dip lane: only enter when the close is at least this fraction below the highest close of the last 60 bars (0 = off). */
  pullbackMin: number;
}

export const VOTE_DEFAULTS: VoteParams = {
  topN: 10,
  filterUniverse: 30,
  minVotes: 3,
  minHistoryBars: 61,
  listingTrimBars: 30,
  trailAtrMult: 3,
  maxHoldBars: 60,
  riskPct: 0.003,
  riskAtrMult: 2,
  capPct: 0.05,
  minPosPct: 0.003,
  slots: 10,
  fundingDays: 14,
  surgeShortDays: 7,
  surgeLongDays: 90,
  pullbackMin: 0,
};

const DAY = 86_400_000;
export const dayNumber = (ms: number): number => Math.floor(ms / DAY);

// ---------- indicators (NaN = undefined; any comparison with NaN is false) ----------
const nanArr = (n: number): number[] => new Array<number>(n).fill(NaN);
export function smaArr(x: readonly number[], n: number): number[] {
  const o = nanArr(x.length);
  let s = 0;
  for (let i = 0; i < x.length; i++) {
    s += x[i]!;
    if (i >= n) s -= x[i - n]!;
    if (i >= n - 1) o[i] = s / n;
  }
  return o;
}
/** Exponential smoothing seeded with the simple average of the first n defined values (research definition). */
function smooth(x: readonly number[], n: number, alpha: number): number[] {
  const o = nanArr(x.length);
  let st = 0;
  while (st < x.length && Number.isNaN(x[st]!)) st++;
  if (st + n > x.length) return o;
  let e = 0;
  for (let i = st; i < st + n; i++) e += x[i]! / n;
  o[st + n - 1] = e;
  for (let i = st + n; i < x.length; i++) {
    e = x[i]! * alpha + e * (1 - alpha);
    o[i] = e;
  }
  return o;
}
export const emaArr = (x: readonly number[], n: number): number[] => smooth(x, n, 2 / (n + 1));
export const rmaArr = (x: readonly number[], n: number): number[] => smooth(x, n, 1 / n);

export interface VoteSeries {
  close: number[];
  atr: number[];
  votes: number[];
  /** Rolling 30-bar average turnover (IDR). */
  turnover: number[];
}

export function voteIndicators(b: readonly VoteBar[]): VoteSeries {
  const n = b.length;
  const c = b.map((x) => x.close);
  const h = b.map((x) => x.high);
  const l = b.map((x) => x.low);
  const tr = new Array<number>(n);
  if (n > 0) tr[0] = h[0]! - l[0]!;
  for (let i = 1; i < n; i++) tr[i] = Math.max(h[i]! - l[i]!, Math.abs(h[i]! - c[i - 1]!), Math.abs(l[i]! - c[i - 1]!));
  const atr = rmaArr(tr, 14);
  const s20 = smaArr(c, 20);
  const e12 = emaArr(c, 12);
  const e26 = emaArr(c, 26);
  const macd = c.map((_, i) => e12[i]! - e26[i]!);
  const sig = emaArr(macd, 9);
  const g = nanArr(n);
  const ls = nanArr(n);
  for (let i = 1; i < n; i++) {
    const d = c[i]! - c[i - 1]!;
    g[i] = Math.max(d, 0);
    ls[i] = Math.max(-d, 0);
  }
  const ag = rmaArr(g, 14);
  const al = rmaArr(ls, 14);
  const rsi = c.map((_, i) => (al[i] === 0 ? 100 : 100 - 100 / (1 + ag[i]! / al[i]!)));
  const votes = new Array<number>(n).fill(0);
  const turnover = new Array<number>(n).fill(NaN);
  let tsum = 0;
  for (let i = 0; i < n; i++) {
    tsum += c[i]! * b[i]!.volume;
    if (i >= 30) tsum -= c[i - 30]! * b[i - 30]!.volume;
    turnover[i] = tsum / Math.min(30, i + 1);
    let up = NaN;
    if (i >= 19) {
      let q = 0;
      for (let j = i - 19; j <= i; j++) q += (c[j]! - s20[i]!) ** 2;
      up = s20[i]! + 2 * Math.sqrt(q / 20);
    }
    let hi20 = -Infinity;
    if (i >= 20) for (let j = i - 20; j < i; j++) hi20 = Math.max(hi20, h[j]!);
    votes[i] =
      Number(rsi[i]! > 60) +
      Number(i >= 20 && c[i]! > hi20) +
      Number(c[i]! > s20[i]!) +
      Number(macd[i]! > sig[i]!) +
      Number(c[i]! > up) +
      Number(i >= 12 && c[i]! / c[i - 12]! - 1 > 0);
  }
  return { close: c, atr, votes, turnover };
}

/** Research data hygiene: a >20x day-to-day close jump is a data error / redenomination; >30% unchanged closes = stale. */
export function seriesProblem(b: readonly VoteBar[]): string | null {
  let same = 0;
  for (let i = 1; i < b.length; i++) {
    const g = b[i]!.close / b[i - 1]!.close;
    if (g > 20 || g < 0.05) return 'price_jump';
    if (b[i]!.close === b[i - 1]!.close) same++;
  }
  return same > b.length * 0.3 ? 'stale_prices' : null;
}

const mavg = (m: ReadonlyMap<number, number> | undefined, lastDay: number, n: number): number => {
  if (!m) return NaN;
  let s = 0;
  let k = 0;
  for (let d = lastDay - n + 1; d <= lastDay; d++) {
    const v = m.get(d);
    if (v !== undefined && Number.isFinite(v)) {
      s += v;
      k++;
    }
  }
  return k >= Math.ceil(n * 0.7) ? s / k : NaN;
};

export interface VoteInput {
  /** Finalized daily bars per Indodax symbol, ascending. */
  bars: ReadonlyMap<string, readonly VoteBar[]>;
  benchmark: string;
  /** First bar time the caller asked for; a series that starts later was listed inside the window and gets trimmed. */
  windowStart: number;
  /** symbol -> UTC day number -> sum of that day's Binance perp funding rates. */
  funding?: ReadonlyMap<string, ReadonlyMap<number, number>> | undefined;
  /** symbol -> UTC day number -> Binance spot quote volume of that day. */
  quoteVolume?: ReadonlyMap<string, ReadonlyMap<number, number>> | undefined;
  /** Open positions: entry bar = the bar whose open we bought at (the first bar after the signal bar). */
  held: ReadonlyMap<string, { entryBarTime: number }>;
}

export interface VoteRow {
  symbol: string;
  rank: number;
  turnover: number;
  votes: number;
  close: number;
  atr: number;
  funding14d: number | null;
  surge: number | null;
  crowded: boolean;
  surging: boolean;
  /** close / highest close of the last 60 bars - 1 (<= 0). */
  fromHigh60: number;
}

export interface VoteEntry {
  symbol: string;
  rank: number;
  votes: number;
  close: number;
  atr: number;
  /** Initial protective level (close - trailAtrMult x ATR) for risk accounting. */
  stop: number;
  /** Target position size as a fraction of equity (before the risk engine's own limits). */
  targetFrac: number;
}

export interface VoteExit {
  symbol: string;
  reason: 'trail_stop' | 'max_hold';
  stop: number;
}

export interface VoteDecision {
  /** Time of the decision bar (last finalized bar of the benchmark). */
  asOf: number;
  regime: boolean;
  macro: boolean;
  tradeable: boolean;
  /** Top filterUniverse pairs by turnover, ranked (the first topN form the trading universe). */
  universe: VoteRow[];
  entries: VoteEntry[];
  exits: VoteExit[];
  /** Current trailing level and bars held for every held symbol with usable data. */
  trail: Map<string, { stop: number; bars: number }>;
  excluded: { symbol: string; reason: string }[];
  /** Pairs whose filter could not be evaluated (no Binance data), for the report. */
  unfiltered: string[];
}

export function decideVote(inp: VoteInput, params: Partial<VoteParams> = {}): VoteDecision {
  const p = { ...VOTE_DEFAULTS, ...params };
  const bench = inp.bars.get(inp.benchmark);
  const asOf = bench?.[bench.length - 1]?.time ?? NaN;
  const empty: VoteDecision = { asOf, regime: false, macro: false, tradeable: false, universe: [], entries: [], exits: [], trail: new Map(), excluded: [], unfiltered: [] };
  if (!bench || bench.length < 200) return empty;

  // BTC regime (SMA50) and macro guard (SMA200) on the decision bar.
  const bc = bench.map((x) => x.close);
  const last = bc.length - 1;
  const regime = bc[last]! > smaArr(bc, 50)[last]!;
  const macro = bc[last]! > smaArr(bc, 200)[last]!;

  const excluded: VoteDecision['excluded'] = [];
  const ind = new Map<string, { s: VoteSeries; bars: readonly VoteBar[] }>();
  for (const [sym, raw] of inp.bars) {
    if (raw.length === 0) continue;
    const listedInside = raw[0]!.time > inp.windowStart + 2 * DAY;
    const b = listedInside ? raw.slice(p.listingTrimBars) : raw;
    const prob = b.length ? seriesProblem(b) : 'no_bars';
    if (prob) {
      excluded.push({ symbol: sym, reason: prob });
      continue;
    }
    ind.set(sym, { s: voteIndicators(b), bars: b });
  }

  // Liquidity ranking on the decision bar: only pairs that HAVE that bar and enough history.
  const ranked: { sym: string; t: number }[] = [];
  for (const [sym, { s, bars }] of ind) {
    const j = bars.length - 1;
    if (bars[j]!.time !== asOf || j < p.minHistoryBars - 1) continue;
    ranked.push({ sym, t: s.turnover[j]! });
  }
  ranked.sort((a, b) => b.t - a.t);
  const top = ranked.slice(0, p.filterUniverse);

  // Non-technical filters: top tercile within the liquid universe (signal known at the end of the decision day).
  const dayK = dayNumber(asOf);
  const fund = new Map(top.map(({ sym }) => [sym, mavg(inp.funding?.get(sym), dayK, p.fundingDays)]));
  const surge = new Map(
    top.map(({ sym }) => {
      const qv = inp.quoteVolume?.get(sym);
      return [sym, Math.log(mavg(qv, dayK, p.surgeShortDays) / mavg(qv, dayK, p.surgeLongDays))];
    }),
  );
  const flagTop = (m: Map<string, number>): Set<string> => {
    const v = [...m].filter(([, x]) => Number.isFinite(x)).sort((a, b) => b[1] - a[1]);
    return v.length < 6 ? new Set() : new Set(v.slice(0, Math.floor(v.length / 3)).map(([s]) => s));
  };
  const crowded = flagTop(fund);
  const surging = flagTop(surge);

  const universe: VoteRow[] = top.map(({ sym, t }, rank) => {
    const { s } = ind.get(sym)!;
    const j = s.close.length - 1;
    const f = fund.get(sym)!;
    const sg = surge.get(sym)!;
    return {
      symbol: sym,
      rank,
      turnover: t,
      votes: s.votes[j]!,
      close: s.close[j]!,
      atr: s.atr[j]!,
      funding14d: Number.isFinite(f) ? f : null,
      surge: Number.isFinite(sg) ? sg : null,
      crowded: crowded.has(sym),
      surging: surging.has(sym),
      fromHigh60: s.close[j]! / Math.max(...s.close.slice(Math.max(0, j - 59), j + 1)) - 1,
    };
  });

  // Exits for held positions (evaluated whatever the regime: the trailing stop is the only exit besides max hold).
  const exits: VoteExit[] = [];
  const trail = new Map<string, { stop: number; bars: number }>();
  for (const [sym, h] of inp.held) {
    const it = ind.get(sym);
    if (!it) continue;
    const j = it.bars.length - 1;
    // Walk every bar since entry: a breach on an earlier bar (missed tick, failed sell) still means "exit now".
    let hc = -Infinity;
    let n = 0;
    let breached = false;
    let stop = NaN;
    for (let k = 0; k <= j; k++) {
      if (it.bars[k]!.time < h.entryBarTime) continue;
      hc = Math.max(hc, it.s.close[k]!);
      n++;
      stop = hc - p.trailAtrMult * it.s.atr[k]!;
      if (it.s.close[k]! < stop) breached = true;
    }
    if (n === 0) continue; // entry bar not finalized yet
    trail.set(sym, { stop, bars: n });
    if (breached) exits.push({ symbol: sym, reason: 'trail_stop', stop });
    else if (n >= p.maxHoldBars) exits.push({ symbol: sym, reason: 'max_hold', stop });
  }

  const tradeable = regime && macro;
  const entries: VoteEntry[] = [];
  if (tradeable) {
    for (const row of universe.slice(0, p.topN)) {
      if (inp.held.has(row.symbol) || row.votes < p.minVotes || row.crowded || row.surging) continue;
      if (p.pullbackMin > 0 && !(row.fromHigh60 <= -p.pullbackMin)) continue;
      if (!(row.atr > 0) || !(row.close > 0)) continue;
      const targetFrac = Math.min(p.riskPct / ((p.riskAtrMult * row.atr) / row.close), p.capPct);
      if (!(targetFrac >= p.minPosPct)) continue;
      entries.push({ symbol: row.symbol, rank: row.rank, votes: row.votes, close: row.close, atr: row.atr, stop: row.close - p.trailAtrMult * row.atr, targetFrac });
    }
  }
  const unfiltered = universe.filter((r) => r.funding14d === null && r.surge === null).map((r) => r.symbol);
  return { asOf, regime, macro, tradeable, universe, entries, exits, trail, excluded, unfiltered };
}
