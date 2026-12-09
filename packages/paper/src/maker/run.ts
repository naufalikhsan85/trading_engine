import pg from 'pg';
import { DEFAULT_MAKER, simulateMaker, summarize } from './sim.js';
import type { MakerParams, MakerSummary, SimSnap, SimTrade } from './sim.js';

const DAY = 86_400_000;

export interface MakerPairReport extends MakerSummary {
  symbol: string;
  snapshots: number;
  trades: number;
  medianSpreadBps: number;
  tick: number;
}

export interface MakerReport {
  at: number;
  windowDays: number;
  /** Real coverage of the data actually found (it can be shorter than the requested window). */
  coverageHours: number;
  assumptions: {
    notionalIdr: number;
    minSpreadBps: number;
    roundTripFeePct: number;
    stopPct: number;
    maxHoldHours: number;
    feesVerified: false;
  };
  pairs: MakerPairReport[];
  total: { cycles: number; netIdr: number; openNetIdr: number; netPerDayIdr: number };
  verdict: 'insufficient_data' | 'negative' | 'marginal' | 'positive';
}

const num = (x: string | undefined): number => (x === undefined ? 0 : Number(x));

/** Smallest positive price step seen between adjacent book levels (0 if unknown). */
function inferTick(levels: readonly (readonly [string, string])[], cur: number): number {
  let t = cur;
  for (let i = 1; i < levels.length; i++) {
    const d = Math.abs(num(levels[i]![0]) - num(levels[i - 1]![0]));
    if (d > 1e-12 && (t === 0 || d < t)) t = d;
  }
  return t;
}

function median(a: number[]): number {
  if (a.length === 0) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)]!;
}

/**
 * Replays recorded book snapshots and trades through the passive-order simulator, one day at a time so memory
 * stays small on a 2 GB host (raw snapshots are reduced to the touch immediately).
 */
export async function runMakerLab(dbUrl: string, now: number, windowDays: number, symbols: readonly string[], over: Partial<MakerParams> = {}): Promise<MakerReport> {
  // Read-only by intent, like the strategy's reader; raw SQL because only the paper runner needs book and trades.
  const pool = new pg.Pool({ connectionString: dbUrl, max: 2, options: '-c default_transaction_read_only=on' });
  const close = (): Promise<void> => pool.end();
  const from = now - windowDays * DAY;
  const pairs: MakerPairReport[] = [];
  let firstTs = Infinity;
  let lastTs = 0;
  try {
    for (const symbol of symbols) {
      const snaps: SimSnap[] = [];
      const trades: SimTrade[] = [];
      let tick = 0;
      for (let t = from; t < now; t += DAY) {
        const range = { from: t, to: Math.min(now, t + DAY) };
        const books = await pool.query<{ ts: string; bid: [string, string]; ask: [string, string]; bids: [string, string][]; asks: [string, string][] }>(
          `select ts, bids->0 as bid, asks->0 as ask, bids, asks from md_orderbook_snapshots
           where exchange = 'indodax' and symbol = $1 and ts >= $2 and ts < $3 order by ts`,
          [symbol, range.from, range.to],
        );
        for (const b of books.rows) {
          if (!b.bid || !b.ask) continue;
          snaps.push({ ts: Number(b.ts), bidPx: num(b.bid[0]), bidQty: num(b.bid[1]), askPx: num(b.ask[0]), askQty: num(b.ask[1]) });
          tick = inferTick(b.bids.slice(0, 5), tick);
          tick = inferTick(b.asks.slice(0, 5), tick);
        }
        const tr = await pool.query<{ ts: string; price: string; qty: string; side: 'buy' | 'sell' }>(
          `select ts, price::text, qty::text, side from md_trades where exchange = 'indodax' and symbol = $1 and ts >= $2 and ts < $3 order by ts`,
          [symbol, range.from, range.to],
        );
        for (const x of tr.rows) trades.push({ ts: Number(x.ts), price: num(x.price), qty: num(x.qty), side: x.side });
      }
      if (snaps.length === 0) continue;
      firstTs = Math.min(firstTs, snaps[0]!.ts);
      lastTs = Math.max(lastTs, snaps[snaps.length - 1]!.ts);
      const params = { ...over, tick };
      const r = simulateMaker(snaps, trades, params);
      const spreads = snaps.map((s) => ((s.askPx - s.bidPx) / ((s.askPx + s.bidPx) / 2)) * 10_000);
      pairs.push({ symbol, snapshots: snaps.length, trades: trades.length, medianSpreadBps: Math.round(median(spreads) * 10) / 10, tick, ...summarize(r) });
    }
  } finally {
    await close();
  }
  const p = { ...DEFAULT_MAKER, ...over };
  const coverageHours = lastTs > firstTs ? (lastTs - firstTs) / 3_600_000 : 0;
  const netIdr = pairs.reduce((a, x) => a + x.netIdr, 0);
  const openNetIdr = pairs.reduce((a, x) => a + x.openNetIdr, 0);
  const cycles = pairs.reduce((a, x) => a + x.cycles, 0);
  const enough = cycles >= 30 && coverageHours >= 72;
  // Never extrapolate a per-day figure from a few hours of data: report 0 until the verdict itself is meaningful.
  const perDay = enough ? ((netIdr + openNetIdr) / coverageHours) * 24 : 0;
  // Verdict is deliberately strict: it needs enough closed cycles AND at least a few days of data to say anything.
  const verdict: MakerReport['verdict'] =
    !enough ? 'insufficient_data' : netIdr + openNetIdr <= 0 ? 'negative' : perDay < 5_000 ? 'marginal' : 'positive';
  return {
    at: now,
    windowDays,
    coverageHours: Math.round(coverageHours * 10) / 10,
    assumptions: {
      notionalIdr: p.notionalIdr,
      minSpreadBps: p.minSpreadBps,
      roundTripFeePct: Math.round((p.feeMakerBuy + p.feeMakerSell) * 1e6) / 1e4,
      stopPct: p.stopPct,
      maxHoldHours: p.maxHoldMs / 3_600_000,
      feesVerified: false,
    },
    pairs,
    total: { cycles, netIdr: Math.round(netIdr), openNetIdr: Math.round(openNetIdr), netPerDayIdr: Math.round(perDay) },
    verdict,
  };
}
