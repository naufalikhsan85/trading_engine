import 'dotenv/config';
import { createPgReader } from '../pgReader.js';
import { runV2 } from '../v2.js';
import type { Bar } from '../v2.js';

/** V2 (ATR stop, regime+macro gates, DD breaker) on Indodax IDR daily bars. Survivorship caveat: today's symbol list. */
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const BENCH = 'btc_idr';
const { reader, close } = createPgReader(url);
try {
  const syms = (await reader.listSymbols('indodax')).filter((s) => s.quote.toUpperCase() === 'IDR' && s.status === 'trading');
  const bars = new Map<string, Bar[]>();
  const liquidity = new Map<string, Map<number, number>>();
  for (const s of syms) {
    const c = await reader.getCandles('indodax', s.symbol, '1d', { from: 0, to: Date.now() });
    if (c.length < 150) continue;
    bars.set(s.symbol, c.map((x) => ({ time: x.openTime, open: Number(x.open), high: Number(x.high), low: Number(x.low), close: Number(x.close) })));
    const qv = c.map((x) => (x.quoteVolume != null ? Number(x.quoteVolume) : Number(x.close) * Number(x.volume)));
    const m = new Map<number, number>();
    let sum = 0;
    for (let i = 0; i < c.length; i++) {
      sum += qv[i] as number;
      if (i >= 30) sum -= qv[i - 30] as number;
      if (i >= 29) m.set((c[i] as { openTime: number }).openTime, sum / 30);
    }
    liquidity.set(s.symbol, m);
  }
  console.log(`symbols=${bars.size} bars(btc)=${bars.get(BENCH)?.length}`);
  const row = (label: string, r: ReturnType<typeof runV2>) =>
    console.log(
      `${label}  cagr=${(r.cagr * 100).toFixed(1)}%  ret=${(r.totalReturn * 100).toFixed(0)}%  DD=${(r.maxDrawdown * 100).toFixed(1)}%  calmar=${r.calmar.toFixed(2)}  sharpe=${r.sharpe.toFixed(2)}  exp=${(r.avgExposure * 100).toFixed(0)}%  trades=${r.trades.length}  win=${(r.winRate * 100).toFixed(0)}%  PF=${r.profitFactor.toFixed(2)}`,
    );
  for (const topLiquid of [10, 20, 40]) {
    for (const exposure of [0.3, 0.6, 0.95]) {
      for (const lb of [12, 20]) {
        row(`liq=${topLiquid} exp=${exposure} L=${lb}`, runV2({ bars, benchmark: BENCH, liquidity }, { topLiquid, targetExposure: exposure, momentumLookback: lb }));
      }
    }
  }
  const half = Math.floor((bars.get(BENCH)?.length ?? 0) / 2);
  const cut = (bars.get(BENCH)?.[half] as Bar).time;
  console.log(`--- split at ${new Date(cut).toISOString().slice(0, 10)} (liq=10 exp=0.6 L=12)`);
  for (const [name, f] of [['first half', (b: Bar[]) => b.filter((x) => x.time < cut)], ['second half', (b: Bar[]) => b.filter((x) => x.time >= cut - 150 * 86400000)]] as const) {
    const sub = new Map([...bars].map(([k, v]) => [k, f(v)] as const).filter(([, v]) => v.length >= 60));
    if (sub.has(BENCH)) row(name, runV2({ bars: sub, benchmark: BENCH, liquidity }, { topLiquid: 10, targetExposure: 0.6 }));
  }
} finally {
  await close();
}
