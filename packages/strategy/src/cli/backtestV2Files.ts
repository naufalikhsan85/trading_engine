import fs from 'node:fs';
import { runV2 } from '../v2.js';
import type { Bar } from '../v2.js';

/**
 * V2 on long Indodax IDR 1d history loaded from JSON files ([time,o,h,l,c,volume] per bar), fetched once
 * from the public history endpoint. Caveats: the file set is today's most liquid pairs (survivorship bias —
 * delisted pairs are absent), liquidity ranking inside the test is point-in-time (trailing 30d IDR volume).
 * Usage: tsx src/cli/backtestV2Files.ts <dir>
 */
const dir = process.argv[2];
if (!dir) throw new Error('usage: backtestV2Files <dir with <symbol>.json>');
const BENCH = 'btc_idr';
const bars = new Map<string, Bar[]>();
const liquidity = new Map<string, Map<number, number>>();
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('_idr.json'))) {
  const sym = f.replace('.json', '');
  const rows = JSON.parse(fs.readFileSync(`${dir}/${f}`, 'utf8')) as number[][];
  if (rows.length < 150) continue;
  bars.set(sym, rows.map((r) => ({ time: r[0] as number, open: r[1] as number, high: r[2] as number, low: r[3] as number, close: r[4] as number })));
  const qv = rows.map((r) => (r[4] as number) * (r[5] as number));
  const m = new Map<number, number>();
  let sum = 0;
  for (let i = 0; i < rows.length; i++) {
    sum += qv[i] as number;
    if (i >= 30) sum -= qv[i - 30] as number;
    if (i >= 29) m.set(rows[i]?.[0] as number, sum / 30);
  }
  liquidity.set(sym, m);
}
const btc = bars.get(BENCH) as Bar[];
console.log(`symbols=${bars.size} btc bars=${btc.length} ${new Date(btc[0]!.time).toISOString().slice(0, 10)} -> ${new Date(btc.at(-1)!.time).toISOString().slice(0, 10)}`);

const sub = (from: number, to: number) => {
  const m = new Map<string, Bar[]>();
  for (const [k, v] of bars) {
    const warm = v.filter((x) => x.time >= from - 150 * 86_400_000 && x.time < to);
    if (warm.length >= 60) m.set(k, warm);
  }
  return m;
};
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const line = (label: string, r: ReturnType<typeof runV2>) =>
  `${label.padEnd(26)} cagr=${pct(r.cagr).padStart(7)} ret=${pct(r.totalReturn).padStart(8)} DD=${pct(r.maxDrawdown).padStart(6)} calmar=${r.calmar.toFixed(2).padStart(5)} sharpe=${r.sharpe.toFixed(2).padStart(5)} exp=${pct(r.avgExposure).padStart(6)} trades=${String(r.trades.length).padStart(3)} win=${(r.winRate * 100).toFixed(0)}% PF=${r.profitFactor.toFixed(2)}`;

const configs: [string, Parameters<typeof runV2>[1]][] = [
  ['top10 exp0.3', { topLiquid: 10, targetExposure: 0.3 }],
  ['top10 exp0.6', { topLiquid: 10, targetExposure: 0.6 }],
  ['top10 exp0.95', { topLiquid: 10, targetExposure: 0.95 }],
  ['top20 exp0.6', { topLiquid: 20, targetExposure: 0.6 }],
  ['top10 exp0.6 L20', { topLiquid: 10, targetExposure: 0.6, momentumLookback: 20 }],
];
console.log('\n=== FULL PERIOD ===');
for (const [n, p] of configs) console.log(line(n, runV2({ bars, benchmark: BENCH, liquidity }, p)));

console.log('\n=== PER CALENDAR YEAR (warm-up bars included, only that year scored) ===');
const years = [2022, 2023, 2024, 2025, 2026];
for (const y of years) {
  const from = Date.UTC(y, 0, 1);
  const to = Date.UTC(y + 1, 0, 1);
  const u = sub(from, to);
  if (!u.has(BENCH)) continue;
  const b = btc.filter((x) => x.time >= from && x.time < to);
  const bh = b.length > 1 ? b.at(-1)!.close / b[0]!.close - 1 : 0;
  const full = runV2({ bars: u, benchmark: BENCH, liquidity }, { topLiquid: 10, targetExposure: 0.6 });
  const ys = full.equity.length - b.length;
  const ret = full.equity.length ? (full.equity.at(-1) as number) / (full.equity[Math.max(0, ys - 1)] as number) - 1 : 0;
  console.log(`${y}  btc buy&hold=${pct(bh).padStart(7)}   V2 top10 exp0.6 ret=${pct(ret).padStart(7)}  trades(total run)=${full.trades.length}`);
}
