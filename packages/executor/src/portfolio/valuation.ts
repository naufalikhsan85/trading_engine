import { ZERO, dec } from './money.js';
import type { Dec, DecInput } from './money.js';
import type { LedgerState } from './ledger.js';

/** Executable mark: best-bid-side (VWAP for the held size) price, never last price. */
export interface Mark {
  /** Conservative sell-side price in IDR. */
  bidPrice: DecInput;
  /** Epoch ms of the underlying order book / price. */
  at: number;
}

export interface Valuation {
  cashTotal: Dec;
  committed: Dec;
  freeCash: Dec;
  cryptoValue: Dec;
  estExitFees: Dec;
  grossEquity: Dec;
  /** cash + crypto at conservative bid − estimated exit fees. The growth metric. */
  netLiquidationEquity: Dec;
  /** True when any held asset has a missing or stale mark: not valid for trading decisions. */
  degraded: boolean;
  degradedReasons: string[];
}

export function valuePortfolio(
  s: LedgerState,
  marks: ReadonlyMap<string, Mark>,
  now: number,
  opts: { maxMarkAgeMs: number; exitFeeRate: DecInput },
): Valuation {
  let crypto = ZERO;
  const reasons: string[] = [];
  const feeRate = dec(opts.exitFeeRate);
  for (const p of s.positions.values()) {
    const m = marks.get(p.symbol);
    if (!m) {
      reasons.push(`no mark for ${p.symbol}`);
      continue;
    }
    if (now - m.at > opts.maxMarkAgeMs || m.at > now + 2_000) reasons.push(`stale mark for ${p.symbol}`);
    crypto = crypto.add(p.qty.mul(m.bidPrice));
  }
  const exitFees = crypto.mul(feeRate);
  const gross = s.cashTotal.add(crypto);
  return {
    cashTotal: s.cashTotal,
    committed: s.committed,
    freeCash: s.cashTotal.sub(s.committed),
    cryptoValue: crypto,
    estExitFees: exitFees,
    grossEquity: gross,
    netLiquidationEquity: gross.sub(exitFees),
    degraded: reasons.length > 0,
    degradedReasons: reasons,
  };
}

/**
 * Daily return adjusted for external flows (spec 3.2): (end − start − netFlow) / start.
 * Deposits are not profit, withdrawals are not loss.
 */
export function dailyReturn(equityStart: DecInput, equityEnd: DecInput, netExternalFlow: DecInput): Dec {
  const s = dec(equityStart);
  if (s.lte(0)) throw new Error('equityStart must be > 0');
  return dec(equityEnd).sub(equityStart).sub(netExternalFlow).div(s);
}
