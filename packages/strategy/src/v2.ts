/**
 * Strategy V2 (ported from legacy/engine portfolioBacktest + portfolioStrategy): cross-sectional
 * relative-strength top-K rotation on daily bars, gated by a BTC regime (SMA50 + ADX trend) and a macro
 * guard (BTC > SMA100), ATR stop, no take-profit, portfolio drawdown breaker.
 * Research code: plain numbers (not money), no I/O. Decisions use each bar's close; stops trigger intrabar
 * on later bars (no lookahead).
 */

export interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export function emaSeries(values: readonly number[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  const k = 2 / (period + 1);
  let prev: number | null = null;
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) {
      out.push(null);
      continue;
    }
    if (prev === null) {
      let s = 0;
      for (let j = i - period + 1; j <= i; j++) s += values[j] as number;
      prev = s / period;
    } else prev = ((values[i] as number) - prev) * k + prev;
    out.push(prev);
  }
  return out;
}

export function smaSeries(values: readonly number[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i] as number;
    if (i >= period) sum -= values[i - period] as number;
    out.push(i >= period - 1 ? sum / period : null);
  }
  return out;
}

function wilder(values: readonly number[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  let prev: number | null = null;
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) {
      out.push(null);
      continue;
    }
    if (prev === null) {
      let s = 0;
      for (let j = i - period + 1; j <= i; j++) s += values[j] as number;
      prev = s / period;
    } else prev = (prev * (period - 1) + (values[i] as number)) / period;
    out.push(prev);
  }
  return out;
}

export function trueRanges(bars: readonly Bar[]): number[] {
  return bars.map((b, i) => {
    if (i === 0) return b.high - b.low;
    const pc = (bars[i - 1] as Bar).close;
    return Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  });
}

export function atrSeries(bars: readonly Bar[], period: number): (number | null)[] {
  return wilder(trueRanges(bars), period);
}

export function adxSeries(bars: readonly Bar[], period: number): { adx: number | null; plusDi: number | null; minusDi: number | null }[] {
  const n = bars.length;
  const pdm = new Array<number>(n).fill(0);
  const mdm = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    const up = (bars[i] as Bar).high - (bars[i - 1] as Bar).high;
    const down = (bars[i - 1] as Bar).low - (bars[i] as Bar).low;
    pdm[i] = up > down && up > 0 ? up : 0;
    mdm[i] = down > up && down > 0 ? down : 0;
  }
  const sTr = wilder(trueRanges(bars), period);
  const sP = wilder(pdm, period);
  const sM = wilder(mdm, period);
  const pdi: (number | null)[] = [];
  const mdi: (number | null)[] = [];
  const dx: (number | null)[] = [];
  for (let i = 0; i < n; i++) {
    const t = sTr[i] ?? null;
    const p = sP[i] ?? null;
    const m = sM[i] ?? null;
    if (t === null || p === null || m === null || t === 0) {
      pdi.push(null);
      mdi.push(null);
      dx.push(null);
      continue;
    }
    const a = (p / t) * 100;
    const b = (m / t) * 100;
    pdi.push(a);
    mdi.push(b);
    dx.push(a + b === 0 ? 0 : (Math.abs(a - b) / (a + b)) * 100);
  }
  const first = dx.findIndex((v) => v !== null);
  const adx: (number | null)[] = new Array(n).fill(null);
  if (first !== -1) {
    const sm = wilder(dx.slice(first).map((v) => v ?? 0), period);
    for (let i = 0; i < sm.length; i++) adx[first + i] = sm[i] ?? null;
  }
  return bars.map((_, i) => ({ adx: adx[i] ?? null, plusDi: pdi[i] ?? null, minusDi: mdi[i] ?? null }));
}

export type Regime = 'BULL' | 'BEAR' | 'SIDEWAYS';

export function regimeSeries(bench: readonly Bar[], smaPeriod = 50, adxPeriod = 14, adxThreshold = 20): (Regime | null)[] {
  const sm = smaSeries(bench.map((b) => b.close), smaPeriod);
  const ad = adxSeries(bench, adxPeriod);
  return bench.map((b, i) => {
    const s = sm[i] ?? null;
    const a = ad[i] as (typeof ad)[number];
    if (s === null || a.adx === null || a.plusDi === null || a.minusDi === null) return null;
    const trending = a.adx >= adxThreshold;
    if (b.close > s && trending && a.plusDi > a.minusDi) return 'BULL';
    if (b.close < s && trending && a.minusDi > a.plusDi) return 'BEAR';
    return 'SIDEWAYS';
  });
}

export interface V2Params {
  topK: number;
  /** Fraction of equity deployed across K slots (the main drawdown lever). */
  targetExposure: number;
  momentumLookback: number;
  emaTrendPeriod: number;
  atrPeriod: number;
  atrMultStop: number;
  macroSmaPeriod: number;
  minRelativeStrength: number;
  allowSideways: boolean;
  /** Liquidate and pause when equity falls this fraction from its peak; 0 disables. */
  maxDrawdownPct: number;
  cooldownBars: number;
  feeBuy: number;
  feeSell: number;
  slippage: number;
  /** Optional point-in-time liquidity filter: keep only the N most liquid symbols at each bar. */
  topLiquid?: number;
  /** Score metrics only from this bar time on (earlier bars are indicator warm-up). Equity is rebased to 1. */
  scoreFrom?: number;
  /** Entries need regime+macro ON for this many consecutive bars (0 = immediate). Exits stay immediate. */
  confirmBars?: number;
  /** Entries need at least this fraction of eligible-universe symbols above their EMA (market breadth); 0 = off. */
  minBreadth?: number;
  /** After a stop-out, block re-entering that symbol for this many bars; 0 = off. */
  reentryCooldown?: number;
}

/** Indodax fees as verified in legacy (FEE_RATE_BUY/SELL) â€” re-verify against current docs before live. */
export const DEFAULT_V2: V2Params = {
  topK: 3,
  targetExposure: 0.3,
  momentumLookback: 12,
  emaTrendPeriod: 50,
  atrPeriod: 14,
  atrMultStop: 2,
  macroSmaPeriod: 100,
  minRelativeStrength: 0,
  allowSideways: false,
  maxDrawdownPct: 0.12,
  cooldownBars: 10,
  feeBuy: 0.002111,
  feeSell: 0.004211,
  slippage: 0.001,
};

export interface V2Universe {
  bars: ReadonlyMap<string, readonly Bar[]>;
  benchmark: string;
  /** symbol -> (bar time -> trailing avg quote volume known at that bar's close). */
  liquidity?: ReadonlyMap<string, ReadonlyMap<number, number>>;
}

export interface V2Trade {
  symbol: string;
  entryTime: number;
  exitTime: number;
  ret: number;
  reason: string;
}

export interface V2Result {
  days: number;
  totalReturn: number;
  cagr: number;
  maxDrawdown: number;
  calmar: number;
  sharpe: number;
  avgExposure: number;
  trades: V2Trade[];
  winRate: number;
  profitFactor: number;
  equity: number[];
}

interface Sig {
  bars: readonly Bar[];
  idx: Map<number, number>;
  rs: (number | null)[];
  mom: (number | null)[];
  ema: (number | null)[];
  atr: (number | null)[];
}

function momentum(bars: readonly Bar[], lb: number): (number | null)[] {
  return bars.map((b, i) => {
    if (i < lb) return null;
    const p = (bars[i - lb] as Bar).close;
    return p > 0 ? (b.close - p) / p : null;
  });
}

function buildSig(bars: readonly Bar[], bench: readonly Bar[], p: V2Params): Sig {
  const mom = momentum(bars, p.momentumLookback);
  const bm = momentum(bench, p.momentumLookback);
  let b = 0;
  const rs = bars.map((bar, i) => {
    const am = mom[i];
    if (am === null || am === undefined) return null;
    while (b + 1 < bench.length && (bench[b + 1] as Bar).time <= bar.time) b++;
    if ((bench[b] as Bar).time > bar.time) return null;
    const x = bm[b];
    return x === null || x === undefined ? null : am - x;
  });
  return {
    bars,
    idx: new Map(bars.map((x, i) => [x.time, i])),
    rs,
    mom,
    ema: emaSeries(bars.map((x) => x.close), p.emaTrendPeriod),
    atr: atrSeries(bars, p.atrPeriod),
  };
}

export interface Eligible {
  rs: number;
  close: number;
  atr: number;
  /** Initial ATR stop for an entry at this bar's close. */
  stop: number;
}

/** Entry filters at bar index i (shared by the backtest and the live decision, so they cannot diverge). */
function evalEligibility(s: Sig, i: number, p: V2Params): Eligible | null {
  const rs = s.rs[i] ?? null;
  const mom = s.mom[i] ?? null;
  const em = s.ema[i] ?? null;
  const a = s.atr[i] ?? null;
  const c = (s.bars[i] as Bar).close;
  if (rs === null || mom === null || em === null || a === null || a <= 0) return null;
  if (mom <= 0 || c <= em || rs < p.minRelativeStrength) return null;
  return { rs, close: c, atr: a, stop: c - a * p.atrMultStop };
}

interface Pos {
  symbol: string;
  entryTime: number;
  entry: number; // fill price incl. slippage
  qty: number;
  stop: number;
}

export function runV2(u: V2Universe, params: Partial<V2Params> = {}): V2Result {
  const p: V2Params = { ...DEFAULT_V2, ...params };
  const bench = u.bars.get(u.benchmark);
  if (!bench) throw new Error(`benchmark ${u.benchmark} missing`);
  const sigs = new Map<string, Sig>();
  for (const [s, b] of u.bars) sigs.set(s, buildSig(b, bench, p));
  const regime = regimeSeries(bench);
  const bClose = bench.map((b) => b.close);
  const bMacro = p.macroSmaPeriod > 0 ? smaSeries(bClose, p.macroSmaPeriod) : null;

  let cash = 1;
  const pos = new Map<string, Pos>();
  const trades: V2Trade[] = [];
  const eq: number[] = [];
  let peak = 1;
  let cooldownUntil = -1;
  let expSum = 0;
  let onStreak = 0;
  const blockedUntil = new Map<string, number>();

  const px = (sym: string, t: number, f: 'close' | 'low'): number | null => {
    const s = sigs.get(sym) as Sig;
    const i = s.idx.get(t);
    return i === undefined ? null : (s.bars[i] as Bar)[f];
  };
  const close = (ps: Pos, price: number, t: number, reason: string): void => {
    const proceeds = ps.qty * price * (1 - p.feeSell);
    cash += proceeds;
    trades.push({ symbol: ps.symbol, entryTime: ps.entryTime, exitTime: t, ret: proceeds / (ps.qty * ps.entry * (1 + p.feeBuy)) - 1, reason });
    pos.delete(ps.symbol);
  };
  const mtm = (t: number): number => {
    let v = 0;
    for (const ps of pos.values()) v += ps.qty * (px(ps.symbol, t, 'close') ?? ps.entry);
    return v;
  };

  for (let bi = 0; bi < bench.length; bi++) {
    const t = (bench[bi] as Bar).time;
    for (const ps of [...pos.values()]) {
      const lo = px(ps.symbol, t, 'low');
      if (lo !== null && lo <= ps.stop) {
        close(ps, ps.stop * (1 - p.slippage), t, 'stop');
        if (p.reentryCooldown) blockedUntil.set(ps.symbol, bi + p.reentryCooldown);
      }
    }
    const reg = regime[bi] ?? null;
    const macro = bMacro === null ? true : (bMacro[bi] ?? null) !== null && (bClose[bi] as number) > (bMacro[bi] as number);
    const regimeOn = macro && (reg === 'BULL' || (p.allowSideways && reg === 'SIDEWAYS'));
    onStreak = regimeOn ? onStreak + 1 : 0;
    const tradeable = bi >= cooldownUntil && macro && (reg === 'BULL' || (p.allowSideways && reg === 'SIDEWAYS'));

    if (!tradeable) {
      for (const ps of [...pos.values()]) {
        const c = px(ps.symbol, t, 'close');
        if (c !== null) close(ps, c * (1 - p.slippage), t, 'regime_off');
      }
    } else {
      let cands = [...sigs.entries()];
      if (p.topLiquid && u.liquidity) {
        const liq = u.liquidity;
        const keep = new Set(
          cands
            .filter(([s]) => s !== u.benchmark && sigs.get(s)?.idx.has(t))
            .map(([s]) => [s, liq.get(s)?.get(t) ?? 0] as const)
            .sort((a, b) => b[1] - a[1])
            .slice(0, p.topLiquid)
            .map(([s]) => s),
        );
        cands = cands.filter(([s]) => keep.has(s));
      }
      const elig: { symbol: string; rs: number; close: number; stop: number }[] = [];
      let above = 0;
      let seen = 0;
      for (const [symbol, s] of cands) {
        const i = s.idx.get(t);
        if (i === undefined) continue;
        const em0 = s.ema[i] ?? null;
        if (em0 !== null) {
          seen++;
          if ((s.bars[i] as Bar).close > em0) above++;
        }
        const e = evalEligibility(s, i, p);
        if (e) elig.push({ symbol, rs: e.rs, close: e.close, stop: e.stop });
      }
      elig.sort((x, y) => y.rs - x.rs);
      const target = new Set(elig.slice(0, p.topK).map((e) => e.symbol));
      for (const ps of [...pos.values()]) {
        if (!target.has(ps.symbol)) {
          const c = px(ps.symbol, t, 'close');
          if (c !== null) close(ps, c * (1 - p.slippage), t, 'dropped_rank');
        }
      }
      const entryOk = onStreak > (p.confirmBars ?? 0) && (!p.minBreadth || (seen > 0 && above / seen >= p.minBreadth));
      for (const e of elig) {
        if (!entryOk) break;
        if ((blockedUntil.get(e.symbol) ?? -1) > bi) continue;
        if (pos.size >= p.topK) break;
        if (!target.has(e.symbol) || pos.has(e.symbol)) continue;
        const equity = cash + mtm(t);
        const slot = Math.min((equity * p.targetExposure) / p.topK, cash / (1 + p.feeBuy));
        if (slot <= 0) continue;
        const price = e.close * (1 + p.slippage);
        const qty = slot / price;
        cash -= qty * price * (1 + p.feeBuy);
        pos.set(e.symbol, { symbol: e.symbol, entryTime: t, entry: price, qty, stop: e.stop });
      }
    }

    let mv = mtm(t);
    let equity = cash + mv;
    if (p.maxDrawdownPct > 0 && peak > 0 && pos.size > 0 && (peak - equity) / peak > p.maxDrawdownPct) {
      for (const ps of [...pos.values()]) {
        const c = px(ps.symbol, t, 'close');
        if (c !== null) close(ps, c * (1 - p.slippage), t, 'dd_breaker');
      }
      mv = 0;
      equity = cash;
      peak = equity;
      cooldownUntil = bi + p.cooldownBars;
    }
    if (equity > peak) peak = equity;
    expSum += equity > 0 ? mv / equity : 0;
    eq.push(equity);
  }

  const times = bench.map((b) => b.time);
  const si = p.scoreFrom === undefined ? 0 : Math.max(0, times.findIndex((x) => x >= (p.scoreFrom as number)));
  const base = si > 0 ? (eq[si - 1] as number) : 1;
  const eqAll = eq;
  eq.splice(0, eq.length, ...eqAll.slice(si).map((v) => v / base));
  if (p.scoreFrom !== undefined) {
    const kept = trades.filter((x) => x.exitTime >= (p.scoreFrom as number));
    trades.splice(0, trades.length, ...kept);
  }
  const n = eq.length;
  const rets = eq.map((v, i) => v / (i === 0 ? 1 : (eq[i - 1] as number)) - 1);
  const mean = n ? rets.reduce((a, b) => a + b, 0) / n : 0;
  const sd = n > 1 ? Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
  let pk = 1;
  let mdd = 0;
  for (const v of eq) {
    pk = Math.max(pk, v);
    mdd = Math.max(mdd, 1 - v / pk);
  }
  const final = n ? (eq[n - 1] as number) : 1;
  const years = n / 365;
  const cagr = years > 0 ? final ** (1 / years) - 1 : 0;
  const wins = trades.filter((x) => x.ret > 0);
  const gw = wins.reduce((a, x) => a + x.ret, 0);
  const gl = trades.filter((x) => x.ret <= 0).reduce((a, x) => a - x.ret, 0);
  return {
    days: n,
    totalReturn: final - 1,
    cagr,
    maxDrawdown: mdd,
    calmar: mdd > 0 ? cagr / mdd : 0,
    sharpe: sd > 0 ? (mean / sd) * Math.sqrt(365) : 0,
    avgExposure: n ? expSum / n : 0,
    trades,
    winRate: trades.length ? wins.length / trades.length : 0,
    profitFactor: gl > 0 ? gw / gl : gw > 0 ? Infinity : 0,
    equity: eq,
  };
}

export interface V2Decision {
  /** Time (open) of the last finalized benchmark bar the decision is based on. */
  asOf: number;
  regime: Regime | null;
  macroOk: boolean;
  /** Regime and macro guard permit holding. False => the portfolio should be all cash. */
  tradeable: boolean;
  /** Eligible symbols, strongest relative strength first (after the liquidity filter). */
  ranked: (Eligible & { symbol: string })[];
  /** Symbols to hold now: top-K of `ranked` (empty when not tradeable). */
  target: string[];
}

/**
 * The V2 decision at the LAST bar of the supplied finalized daily bars — what the live/paper loop acts on.
 * Uses exactly the backtest's regime, macro guard, liquidity filter and eligibility. `liquidityAtLast`
 * maps symbol -> trailing quote volume known at that bar (for the topLiquid filter).
 */
export function decideV2(
  bars: ReadonlyMap<string, readonly Bar[]>,
  benchmark: string,
  params: Partial<V2Params> = {},
  liquidityAtLast?: ReadonlyMap<string, number>,
): V2Decision {
  const p: V2Params = { ...DEFAULT_V2, ...params };
  const bench = bars.get(benchmark);
  if (!bench || bench.length === 0) throw new Error(`benchmark ${benchmark} missing`);
  const bi = bench.length - 1;
  const asOf = (bench[bi] as Bar).time;
  const regime = regimeSeries(bench)[bi] ?? null;
  const sm = p.macroSmaPeriod > 0 ? smaSeries(bench.map((b) => b.close), p.macroSmaPeriod)[bi] ?? null : null;
  const macroOk = p.macroSmaPeriod > 0 ? sm !== null && (bench[bi] as Bar).close > sm : true;
  const tradeable = macroOk && (regime === 'BULL' || (p.allowSideways && regime === 'SIDEWAYS'));
  if (!tradeable) return { asOf, regime, macroOk, tradeable, ranked: [], target: [] };

  let symbols = [...bars.keys()];
  if (p.topLiquid && liquidityAtLast) {
    const keep = new Set(
      symbols
        .filter((s) => s !== benchmark)
        .map((s) => [s, liquidityAtLast.get(s) ?? 0] as const)
        .sort((a, b) => b[1] - a[1])
        .slice(0, p.topLiquid)
        .map(([s]) => s),
    );
    symbols = symbols.filter((s) => keep.has(s));
  }
  const ranked: V2Decision['ranked'] = [];
  for (const symbol of symbols) {
    const b = bars.get(symbol) as readonly Bar[];
    const last = b[b.length - 1] as Bar;
    if (last.time !== asOf) continue; // no bar for the decision day: not eligible
    const e = evalEligibility(buildSig(b, bench, p), b.length - 1, p);
    if (e) ranked.push({ symbol, ...e });
  }
  ranked.sort((x, y) => y.rs - x.rs);
  return { asOf, regime, macroOk, tradeable, ranked, target: ranked.slice(0, p.topK).map((r) => r.symbol) };
}
