import 'dotenv/config';
import { backtestMomentum } from '../backtest.js';
import type { DailySeries } from '../backtest.js';
import { DEFAULT_PARAMS } from '../momentum.js';
import { createPgReader } from '../pgReader.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required (read-only access to md_* is enough)');
const arg = (k: string, d: number) => Number(process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d);

const { reader, close } = createPgReader(url);
try {
  const syms = (await reader.listSymbols('binance')).filter((s) => s.quote === 'USDT' && s.status === 'trading');
  const series = new Map<string, DailySeries>();
  for (const s of syms) {
    const c = await reader.getCandles('binance', s.symbol, '1d', { from: 0, to: Date.now() });
    if (c.length >= 150) series.set(s.symbol, { times: c.map((x) => x.openTime), closes: c.map((x) => Number(x.close)) });
  }
  console.log(`symbols with >=150 daily bars: ${series.size}`);
  for (const topK of [3, 5, 10]) {
    for (const lookbackDays of [14, 30, 60]) {
      const r = backtestMomentum(series, {
        params: { ...DEFAULT_PARAMS, topK, lookbackDays },
        benchmark: 'BTCUSDT',
        rebalanceDays: arg('rebalance', 7),
        costPerTurnover: arg('cost', 0.004),
      });
      console.log(
        `K=${topK} L=${lookbackDays}d  ret=${(r.totalReturn * 100).toFixed(0)}%  cagr=${(r.cagr * 100).toFixed(1)}%  maxDD=${(r.maxDrawdown * 100).toFixed(1)}%  sharpe=${r.sharpe.toFixed(2)}  exposure=${(r.avgExposure * 100).toFixed(0)}%  turnover/reb=${r.avgTurnoverPerRebalance.toFixed(2)}`,
      );
    }
  }
} finally {
  await close();
}
