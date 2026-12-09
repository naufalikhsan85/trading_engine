import 'dotenv/config';
import { backtestMomentum } from '../backtest.js';
import type { DailySeries } from '../backtest.js';
import { DEFAULT_PARAMS } from '../momentum.js';
import { createPgReader } from '../pgReader.js';

/**
 * Liquid-universe momentum backtest on the EXECUTABLE venue: Indodax IDR daily candles.
 * Eligibility is point-in-time (trailing 30d average IDR quote volume), so no look-ahead.
 * Caveat: the symbol list is today's, so delisted pairs are missing (survivorship bias flatters results).
 */
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const arg = (k: string, d: number) => Number(process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d);
const BENCH = process.argv.find((a) => a.startsWith('--bench='))?.split('=')[1] ?? 'btc_idr';
const volWin = 30;

const { reader, close } = createPgReader(url);
try {
  const syms = (await reader.listSymbols('indodax')).filter((s) => s.quote.toUpperCase() === 'IDR' && s.status === 'trading');
  const series = new Map<string, DailySeries>();
  const liquidity = new Map<string, Map<number, number>>();
  for (const s of syms) {
    const c = await reader.getCandles('indodax', s.symbol, '1d', { from: 0, to: Date.now() });
    if (c.length < 150) continue;
    series.set(s.symbol, { times: c.map((x) => x.openTime), closes: c.map((x) => Number(x.close)) });
    const qv = c.map((x) => (x.quoteVolume != null ? Number(x.quoteVolume) : Number(x.close) * Number(x.volume)));
    const m = new Map<number, number>();
    let sum = 0;
    for (let i = 0; i < c.length; i++) {
      sum += qv[i] as number;
      if (i >= volWin) sum -= qv[i - volWin] as number;
      if (i >= volWin - 1) m.set((c[i] as { openTime: number }).openTime, sum / volWin);
    }
    liquidity.set(s.symbol, m);
  }
  console.log(`indodax IDR symbols with >=150d: ${series.size}; benchmark ${BENCH} present: ${series.has(BENCH)}`);
  const days = series.get(BENCH)?.times.length ?? 0;
  console.log(`benchmark bars: ${days}`);
  const cost = arg('cost', 0.005);
  const reb = arg('rebalance', 7);
  for (const topLiquid of [10, 20, 40]) {
    for (const topK of [3, 5]) {
      for (const lookbackDays of [14, 30, 60]) {
        const r = backtestMomentum(series, {
          params: { ...DEFAULT_PARAMS, topK, lookbackDays },
          benchmark: BENCH,
          rebalanceDays: reb,
          costPerTurnover: cost,
          liquidity,
          topLiquid,
        });
        const calmar = r.maxDrawdown > 0 ? r.cagr / r.maxDrawdown : 0;
        console.log(
          `liq=${topLiquid} K=${topK} L=${lookbackDays}d  ret=${(r.totalReturn * 100).toFixed(0)}%  cagr=${(r.cagr * 100).toFixed(1)}%  maxDD=${(r.maxDrawdown * 100).toFixed(1)}%  calmar=${calmar.toFixed(2)}  sharpe=${r.sharpe.toFixed(2)}  exp=${(r.avgExposure * 100).toFixed(0)}%  to/reb=${r.avgTurnoverPerRebalance.toFixed(2)}`,
        );
      }
    }
  }
  // Buy&hold benchmark for reference
  const b = series.get(BENCH);
  if (b) console.log(`${BENCH} buy&hold over full span: ${((b.closes[b.closes.length - 1]! / b.closes[0]! - 1) * 100).toFixed(0)}%`);
} finally {
  await close();
}
