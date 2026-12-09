import fs from 'node:fs';
import { runV2 } from '../v2.js';
import type { Bar, V2Params } from '../v2.js';

/**
 * Expanding-window walk-forward for V2: for each OOS year, pick params by in-sample Calmar (min trades)
 * using ONLY data before that year, then score the following year with those params. Stitch OOS years.
 * Usage: tsx src/cli/walkForwardV2.ts <dir> [variant]. Survivorship caveat applies (today's liquid pairs).
 */
const dir = process.argv[2];
if (!dir) throw new Error('usage: walkForwardV2 <dir>');
const BENCH = 'btc_idr';
const WARM = 150 * 86_400_000;
const all = new Map<string, Bar[]>();
const liq = new Map<string, Map<number, number>>();
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('_idr.json'))) {
  const sym = f.replace('.json', '');
  const rows = JSON.parse(fs.readFileSync(`${dir}/${f}`, 'utf8')) as number[][];
  if (rows.length < 150) continue;
  all.set(sym, rows.map((r) => ({ time: r[0] as number, open: r[1] as number, high: r[2] as number, low: r[3] as number, close: r[4] as number })));
  const m = new Map<number, number>();
  let sum = 0;
  const qv = rows.map((r) => (r[4] as number) * (r[5] as number));
  for (let i = 0; i < rows.length; i++) {
    sum += qv[i] as number;
    if (i >= 30) sum -= qv[i - 30] as number;
    if (i >= 29) m.set(rows[i]?.[0] as number, sum / 30);
  }
  liq.set(sym, m);
}
const upTo = (to: number, from: number) => {
  const m = new Map<string, Bar[]>();
  for (const [k, v] of all) {
    const x = v.filter((b) => b.time >= from - WARM && b.time < to);
    if (x.length >= 60) m.set(k, x);
  }
  return m;
};

const grid: Partial<V2Params>[] = [];
for (const topLiquid of [5, 10, 15])
  for (const targetExposure of [0.3, 0.6])
    for (const momentumLookback of [12, 20, 30])
      for (const atrMultStop of [2, 3])
        for (const maxDrawdownPct of [0.12, 0.2]) grid.push({ topLiquid, targetExposure, momentumLookback, atrMultStop, maxDrawdownPct });

const VARIANTS: Record<string, Partial<V2Params>> = {
  baseline: {},
  confirm5: { confirmBars: 5 },
  breadth50: { minBreadth: 0.5 },
  cooldown10: { reentryCooldown: 10 },
  all3: { confirmBars: 5, minBreadth: 0.5, reentryCooldown: 10 },
};
const variantName = process.argv[3] ?? 'baseline';
const extra = VARIANTS[variantName];
if (!extra) throw new Error(`unknown variant ${variantName}`);
const start = Date.UTC(2021, 5, 18);
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
let stitched = 1;
let btcStitched = 1;
const btc = all.get(BENCH) as Bar[];
let totalTrades = 0;
console.log(`variant=${variantName} grid=${grid.length} configs`);
for (const y of [2023, 2024, 2025, 2026]) {
  const from = Date.UTC(y, 0, 1);
  const to = Date.UTC(y + 1, 0, 1);
  const isU = upTo(from, start);
  let best: { p: Partial<V2Params>; calmar: number; pf: number; n: number } | null = null;
  for (const p of grid) {
    const r = runV2({ bars: isU, benchmark: BENCH, liquidity: liq }, { ...p, ...extra, scoreFrom: start + WARM });
    if (r.trades.length < 25) continue;
    if (!best || r.calmar > best.calmar) best = { p, calmar: r.calmar, pf: r.profitFactor, n: r.trades.length };
  }
  if (!best) {
    console.log(`${y}: no config with >=25 IS trades`);
    continue;
  }
  const oos = runV2({ bars: upTo(to, from), benchmark: BENCH, liquidity: liq }, { ...best.p, ...extra, scoreFrom: from });
  const b = btc.filter((x) => x.time >= from && x.time < to);
  const bh = b.at(-1)!.close / b[0]!.close - 1;
  stitched *= 1 + oos.totalReturn;
  btcStitched *= 1 + bh;
  totalTrades += oos.trades.length;
  const p = best.p;
  console.log(
    `OOS ${y}: picked top${p.topLiquid} exp${p.targetExposure} L${p.momentumLookback} atr${p.atrMultStop} brk${p.maxDrawdownPct} (IS calmar ${best.calmar.toFixed(2)} PF ${best.pf.toFixed(2)} n=${best.n}) -> OOS ret=${pct(oos.totalReturn)} DD=${pct(oos.maxDrawdown)} PF=${oos.profitFactor.toFixed(2)} trades=${oos.trades.length} | btc b&h ${pct(bh)}`,
  );
}
console.log(`STITCHED OOS 2023-2026: V2 ${pct(stitched - 1)} (CAGR ${pct(stitched ** (1 / 4) - 1)}), trades=${totalTrades}; BTC b&h ${pct(btcStitched - 1)}`);
