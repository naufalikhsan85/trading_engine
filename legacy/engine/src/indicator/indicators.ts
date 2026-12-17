import { Decimal } from 'decimal.js';
import type { Kline } from '../shared/types/exchange.js';

/** Minimal OHLC shape consumed by range-based indicators (ATR/ADX). */
export interface Candle {
  high: number;
  low: number;
  close: number;
}

/** Extracts closing prices from klines as numbers. */
export function closes(klines: Kline[]): number[] {
  return klines.map((k) => Number(k.close));
}

/** Extracts OHLC candles from klines as numbers. */
export function candles(klines: Kline[]): Candle[] {
  return klines.map((k) => ({ high: Number(k.high), low: Number(k.low), close: Number(k.close) }));
}

/**
 * Simple Moving Average. Returns an array aligned to `values`, with `null` for the warmup region
 * (indices < period - 1). Uses a Decimal running sum so long series don't accumulate float error.
 */
export function sma(values: number[], period: number): (number | null)[] {
  if (period <= 0) throw new Error('period must be > 0');
  const out: (number | null)[] = [];
  let sum = new Decimal(0);
  for (let i = 0; i < values.length; i++) {
    sum = sum.add(values[i] ?? 0);
    if (i >= period) sum = sum.sub(values[i - period] ?? 0);
    out.push(i >= period - 1 ? sum.div(period).toNumber() : null);
  }
  return out;
}

/**
 * Exponential Moving Average, seeded with the SMA of the first `period` values (Wilder/TA-Lib
 * convention). Returns `null` for the warmup region.
 */
export function ema(values: number[], period: number): (number | null)[] {
  if (period <= 0) throw new Error('period must be > 0');
  const out: (number | null)[] = [];
  const k = new Decimal(2).div(period + 1);
  let prev: Decimal | null = null;

  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) {
      out.push(null);
      continue;
    }
    if (prev === null) {
      let seed = new Decimal(0);
      for (let j = i - period + 1; j <= i; j++) seed = seed.add(values[j] ?? 0);
      prev = seed.div(period);
    } else {
      prev = new Decimal(values[i] ?? 0).sub(prev).mul(k).add(prev);
    }
    out.push(prev.toNumber());
  }
  return out;
}

/**
 * Relative Strength Index (Wilder). Oscillates 0-100; low values (<30) indicate oversold, high
 * (>70) overbought. Seeded with the simple average gain/loss over the first `period`, then Wilder
 * smoothing. Returns `null` during warmup.
 */
export function rsi(values: number[], period: number): (number | null)[] {
  if (period <= 0) throw new Error('period must be > 0');
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length <= period) return out;

  let avgGain = new Decimal(0);
  let avgLoss = new Decimal(0);
  // Seed with the average gain/loss over the first `period` deltas (indices 1..period).
  for (let i = 1; i <= period; i++) {
    const change = new Decimal(values[i] ?? 0).sub(values[i - 1] ?? 0);
    if (change.gt(0)) avgGain = avgGain.add(change);
    else avgLoss = avgLoss.add(change.abs());
  }
  avgGain = avgGain.div(period);
  avgLoss = avgLoss.div(period);
  out[period] = rsiFrom(avgGain, avgLoss);

  for (let i = period + 1; i < values.length; i++) {
    const change = new Decimal(values[i] ?? 0).sub(values[i - 1] ?? 0);
    const gain = change.gt(0) ? change : new Decimal(0);
    const loss = change.lt(0) ? change.abs() : new Decimal(0);
    avgGain = avgGain.mul(period - 1).add(gain).div(period);
    avgLoss = avgLoss.mul(period - 1).add(loss).div(period);
    out[i] = rsiFrom(avgGain, avgLoss);
  }
  return out;
}

function rsiFrom(avgGain: Decimal, avgLoss: Decimal): number {
  if (avgLoss.isZero()) return 100;
  const rs = avgGain.div(avgLoss);
  return new Decimal(100).sub(new Decimal(100).div(rs.add(1))).toNumber();
}

export interface BollingerBand {
  middle: number;
  upper: number;
  lower: number;
}

/**
 * Bollinger Bands: middle = SMA(period), upper/lower = middle ± mult * population stddev. Price below
 * the lower band is "stretched" below its mean — a mean-reversion entry trigger. `null` during warmup.
 */
export function bollinger(values: number[], period: number, mult: number): (BollingerBand | null)[] {
  if (period <= 0) throw new Error('period must be > 0');
  const middle = sma(values, period);
  return values.map((_, i) => {
    const mid = middle[i] ?? null;
    if (mid === null) return null;
    let sumSq = new Decimal(0);
    for (let j = i - period + 1; j <= i; j++) {
      sumSq = sumSq.add(new Decimal(values[j] ?? 0).sub(mid).pow(2));
    }
    const sd = sumSq.div(period).sqrt();
    return {
      middle: mid,
      upper: new Decimal(mid).add(sd.mul(mult)).toNumber(),
      lower: new Decimal(mid).sub(sd.mul(mult)).toNumber(),
    };
  });
}

/** True Range per candle: max(high-low, |high-prevClose|, |low-prevClose|). First bar uses high-low. */
export function trueRanges(data: Candle[]): number[] {
  return data.map((c, i) => {
    const high = new Decimal(c.high);
    const low = new Decimal(c.low);
    if (i === 0) return high.sub(low).toNumber();
    const prevClose = new Decimal(data[i - 1]!.close);
    return Decimal.max(high.sub(low), high.sub(prevClose).abs(), low.sub(prevClose).abs()).toNumber();
  });
}

/** Wilder's smoothing: seed = SMA of first `period`, then s = (prev*(period-1) + x) / period. */
function wilderSmooth(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  let prev: Decimal | null = null;
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) {
      out.push(null);
      continue;
    }
    if (prev === null) {
      let seed = new Decimal(0);
      for (let j = i - period + 1; j <= i; j++) seed = seed.add(values[j] ?? 0);
      prev = seed.div(period);
    } else {
      prev = prev.mul(period - 1).add(values[i] ?? 0).div(period);
    }
    out.push(prev.toNumber());
  }
  return out;
}

/** Average True Range (Wilder). Returns `null` during warmup. */
export function atr(data: Candle[], period: number): (number | null)[] {
  if (period <= 0) throw new Error('period must be > 0');
  return wilderSmooth(trueRanges(data), period);
}

export interface AdxPoint {
  adx: number | null;
  plusDi: number | null;
  minusDi: number | null;
}

/**
 * Average Directional Index with +DI / -DI (Wilder). Quantifies trend strength: ADX rising above
 * ~20-25 indicates a trending regime; low ADX indicates chop/sideways. Returns points aligned to
 * `data`, with nulls during warmup.
 */
export function adx(data: Candle[], period: number): AdxPoint[] {
  if (period <= 0) throw new Error('period must be > 0');
  const n = data.length;
  const plusDm: number[] = new Array(n).fill(0);
  const minusDm: number[] = new Array(n).fill(0);

  for (let i = 1; i < n; i++) {
    const upMove = new Decimal(data[i]!.high).sub(data[i - 1]!.high);
    const downMove = new Decimal(data[i - 1]!.low).sub(data[i]!.low);
    plusDm[i] = upMove.gt(downMove) && upMove.gt(0) ? upMove.toNumber() : 0;
    minusDm[i] = downMove.gt(upMove) && downMove.gt(0) ? downMove.toNumber() : 0;
  }

  const tr = trueRanges(data);
  const smTr = wilderSmooth(tr, period);
  const smPlusDm = wilderSmooth(plusDm, period);
  const smMinusDm = wilderSmooth(minusDm, period);

  const plusDi: (number | null)[] = [];
  const minusDi: (number | null)[] = [];
  const dx: (number | null)[] = [];
  for (let i = 0; i < n; i++) {
    const t = smTr[i] ?? null;
    const p = smPlusDm[i] ?? null;
    const m = smMinusDm[i] ?? null;
    if (t === null || p === null || m === null || t === 0) {
      plusDi.push(null);
      minusDi.push(null);
      dx.push(null);
      continue;
    }
    const pdi = new Decimal(p).div(t).mul(100);
    const mdi = new Decimal(m).div(t).mul(100);
    plusDi.push(pdi.toNumber());
    minusDi.push(mdi.toNumber());
    const sum = pdi.add(mdi);
    dx.push(sum.isZero() ? 0 : pdi.sub(mdi).abs().div(sum).mul(100).toNumber());
  }

  // ADX = Wilder-smoothed DX over the points where DX is defined.
  const firstDx = dx.findIndex((v) => v !== null);
  const adxValues: (number | null)[] = new Array(n).fill(null);
  if (firstDx !== -1) {
    const definedDx = dx.slice(firstDx).map((v) => v ?? 0);
    const smoothed = wilderSmooth(definedDx, period);
    for (let i = 0; i < smoothed.length; i++) adxValues[firstDx + i] = smoothed[i] ?? null;
  }

  return data.map((_, i) => ({ adx: adxValues[i] ?? null, plusDi: plusDi[i] ?? null, minusDi: minusDi[i] ?? null }));
}
