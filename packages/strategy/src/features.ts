/** Pure feature functions over closing prices (oldest first). Numbers are fine here: features are
 * ranking inputs, not money amounts. */

export function pctReturn(closes: readonly number[], lookback: number): number | null {
  if (lookback < 1 || closes.length <= lookback) return null;
  const past = closes[closes.length - 1 - lookback];
  const last = closes[closes.length - 1];
  if (past === undefined || last === undefined || past <= 0) return null;
  return last / past - 1;
}

export function sma(closes: readonly number[], period: number): number | null {
  if (period < 1 || closes.length < period) return null;
  let sum = 0;
  for (let i = closes.length - period; i < closes.length; i++) sum += closes[i] ?? 0;
  return sum / period;
}

/** Standard deviation of simple daily returns over the last `period` returns. */
export function realizedVol(closes: readonly number[], period: number): number | null {
  if (period < 2 || closes.length <= period) return null;
  const rets: number[] = [];
  for (let i = closes.length - period; i < closes.length; i++) {
    const prev = closes[i - 1];
    const cur = closes[i];
    if (prev === undefined || cur === undefined || prev <= 0) return null;
    rets.push(cur / prev - 1);
  }
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1);
  return Math.sqrt(variance);
}
