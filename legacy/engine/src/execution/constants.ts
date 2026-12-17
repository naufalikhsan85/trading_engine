import type { ExchangeName } from '../shared/enums/exchange.js';

/** Minimum safety score for entry (TRADING_RULES.md): Final Score >= minScore AND Safety Score >= 60 AND Confidence Score >= minConfidence. */
export const MIN_SAFETY_SCORE = 60;

/** Per-position hard stop loss: exit once the mark price falls this far below entry. */
export const STOP_LOSS_PCT = 0.03;
/** Per-position take profit: exit once the mark price rises this far above entry. */
export const TAKE_PROFIT_PCT = 0.05;
/**
 * Hysteresis buffer for score-based exits: a position is only closed on a deteriorating score once
 * the final score drops below (minScore - buffer), preventing whipsaw around the entry threshold.
 */
export const EXIT_SCORE_BUFFER = 5;
/** Minimum time a position must be held before a score-based exit is allowed (ms). SL/TP override this. */
export const MIN_HOLDING_MS = 60_000;

/**
 * How long a live order may rest unfilled (or partially filled) before it is cancelled. Marketable
 * orders should fill within seconds; one that lingers is tying up capital (or leaving an untracked
 * partial holding), so it is cancelled and reconciled.
 */
export const ORDER_STALE_MS = 90_000;

/**
 * Maximum time a position with a deteriorated score may sit inside the fee/slippage dead-zone
 * (see exitBreakevenPct) before being force-closed anyway. Without this, a position whose thesis
 * has soured but whose price hasn't moved enough to clear costs could occupy one of the limited
 * open-position slots indefinitely, starving better opportunities. SL/TP still fire earlier.
 */
export const MAX_DEAD_ZONE_HOLDING_MS = 4 * 60 * 60 * 1000;

/**
 * Exchange cost rate for the BUY (entry) leg, applied to entry notional in realized PnL.
 * BINANCE: standard VIP0 taker fee (0.1%), symmetric for BUY/SELL.
 * INDODAX: trades the IDR market (e.g. BTC_IDR), Taker, "all-in fee" (0.20% service fee +
 * 0.0111% CFX fee, 0% tax on buys) = 0.2111% per Indodax's PRO Mode fee schedule. The bot
 * only places marketable (taker) orders, so the taker column applies.
 */
export const FEE_RATE_BUY: Record<ExchangeName, number> = {
  BINANCE: 0.001,
  INDODAX: 0.002111,
};

/**
 * Exchange cost rate for the SELL (exit) leg, applied to exit notional in realized PnL.
 * BINANCE: standard VIP0 taker fee (0.1%), symmetric for BUY/SELL.
 * INDODAX: IDR market, Taker, "all-in fee" (0.20% service fee + 0.21% PPh tax on sells since
 * PMK 50/2025 + 0.0111% CFX fee) = 0.4211% per Indodax's PRO Mode fee schedule - notably
 * higher than the BUY side because of the sell-side tax.
 */
export const FEE_RATE_SELL: Record<ExchangeName, number> = {
  BINANCE: 0.001,
  INDODAX: 0.004211,
};

/**
 * Slippage buffer applied to the live best ask/bid when placing marketable LIMIT orders.
 * A BUY is priced at ask*(1+buffer) and a SELL at bid*(1-buffer) so the order crosses the
 * spread and fills promptly instead of resting unfilled, while capping the worst-case price.
 */
export const MARKETABLE_SLIPPAGE_PCT = 0.002;

/**
 * Round-trip cost (entry + exit) from taker fees and marketable-order slippage, per exchange.
 * Used as a dead-zone for score-based exits: a position should not be closed on score
 * deterioration alone if the price move so far wouldn't even cover this cost (it would
 * realize a loss purely from fees/slippage, not from the market move).
 */
export function exitBreakevenPct(exchange: ExchangeName): number {
  return FEE_RATE_BUY[exchange] + FEE_RATE_SELL[exchange] + MARKETABLE_SLIPPAGE_PCT * 2;
}
