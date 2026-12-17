import { Decimal } from 'decimal.js';
import type { Kline } from '../shared/types/exchange.js';
import type { ExchangeName } from '../shared/enums/exchange.js';
import { FEE_RATE_BUY, FEE_RATE_SELL } from '../execution/constants.js';

/** Context handed to the strategy on each bar. `history` contains candles up to AND including the
 *  current bar (index `i`); there is no lookahead beyond it. */
export interface BarContext {
  i: number;
  candle: Kline;
  history: Kline[];
  position: OpenPosition | null;
  equity: number;
}

export interface OpenPosition {
  entryTime: number;
  entryPrice: string;
  quantity: string;
  stopLoss: string | null;
  takeProfit: string | null;
  reason: string;
  /** Highest close seen since entry — the high-water mark a trailing stop ratchets against. */
  highWaterClose: string;
  /** Trailing-stop distance as a fraction of the high-water close; null disables trailing. */
  trailStopPct: number | null;
}

/**
 * A strategy reacts to each bar. When flat it may ENTER; when in a position it may EXIT; else HOLD.
 * `trailStopPct` (optional on ENTER) makes the engine ratchet the stop up to
 * highWaterClose * (1 - trailStopPct) at each bar close, locking in profit as winners run.
 */
export type StrategyDecision =
  | { type: 'ENTER'; stopLoss?: number; takeProfit?: number; sizeFraction?: number; trailStopPct?: number; reason?: string }
  | { type: 'EXIT'; reason?: string }
  | { type: 'HOLD' };

export type Strategy = (ctx: BarContext) => StrategyDecision;

export interface BacktestConfig {
  exchange: ExchangeName;
  startingCapital: number;
  /** Fraction of equity to deploy per trade when the strategy doesn't specify one (0..1). */
  defaultSizeFraction?: number;
  /** Flat slippage applied to every fill (backtest has no historical order book for depth-aware modeling). */
  slippagePct?: number;
  /** Bars to skip before the strategy is consulted (indicator warmup). */
  warmupBars?: number;
}

export interface BacktestTrade {
  entryTime: number;
  exitTime: number;
  entryPrice: string;
  exitPrice: string;
  quantity: string;
  grossPnl: string;
  fees: string;
  netPnl: string;
  returnPct: number;
  barsHeld: number;
  entryReason: string;
  exitReason: string;
}

export interface EquityPoint {
  time: number;
  equity: string;
}

export interface BacktestResult {
  trades: BacktestTrade[];
  equityCurve: EquityPoint[];
  startingEquity: string;
  finalEquity: string;
}

/**
 * Event-driven, long-only spot backtest. Decisions are made on each bar's close; engine-managed
 * stop-loss / take-profit are checked intrabar (low for SL, high for TP, SL prioritized as the
 * conservative case). Per-side fees and a flat slippage are charged on every fill.
 *
 * Limitation: slippage is flat because klines carry no order-book depth. Live execution uses
 * order-book marketable pricing; depth-aware backtest slippage needs stored order-book history.
 */
export function runBacktest(klines: Kline[], strategy: Strategy, config: BacktestConfig): BacktestResult {
  const feeBuy = new Decimal(FEE_RATE_BUY[config.exchange] ?? 0);
  const feeSell = new Decimal(FEE_RATE_SELL[config.exchange] ?? 0);
  const slip = new Decimal(config.slippagePct ?? 0);
  const defaultSize = new Decimal(config.defaultSizeFraction ?? 1);
  const warmup = config.warmupBars ?? 0;

  let cash = new Decimal(config.startingCapital);
  let position: OpenPosition | null = null;
  const trades: BacktestTrade[] = [];
  const equityCurve: EquityPoint[] = [];

  const markEquity = (closePrice: string): Decimal =>
    position ? cash.add(new Decimal(closePrice).mul(position.quantity)) : cash;

  const closeOut = (exitPrice: Decimal, exitTime: number, exitReason: string, candleIndex: number): void => {
    if (!position) return;
    const qty = new Decimal(position.quantity);
    const entryNotional = new Decimal(position.entryPrice).mul(qty);
    const exitNotional = exitPrice.mul(qty);
    const grossPnl = exitNotional.sub(entryNotional);
    const fees = entryNotional.mul(feeBuy).add(exitNotional.mul(feeSell));
    const netPnl = grossPnl.sub(fees);

    cash = cash.add(exitNotional).sub(exitNotional.mul(feeSell));
    const returnPct = entryNotional.gt(0) ? netPnl.div(entryNotional).mul(100).toNumber() : 0;

    trades.push({
      entryTime: position.entryTime,
      exitTime,
      entryPrice: position.entryPrice,
      exitPrice: exitPrice.toFixed(8),
      quantity: qty.toFixed(8),
      grossPnl: grossPnl.toFixed(8),
      fees: fees.toFixed(8),
      netPnl: netPnl.toFixed(8),
      returnPct,
      barsHeld: candleIndex - klines.findIndex((k) => k.openTime === position!.entryTime),
      entryReason: position.reason,
      exitReason,
    });
    position = null;
  };

  for (let i = 0; i < klines.length; i++) {
    const candle = klines[i]!;
    if (i < warmup) {
      equityCurve.push({ time: candle.openTime, equity: markEquity(candle.close).toFixed(8) });
      continue;
    }

    // 1) Engine-managed intrabar protective exits (SL checked before TP — conservative).
    if (position) {
      const low = new Decimal(candle.low);
      const high = new Decimal(candle.high);
      if (position.stopLoss && low.lte(position.stopLoss)) {
        closeOut(new Decimal(position.stopLoss).mul(new Decimal(1).sub(slip)), candle.closeTime, 'stop_loss', i);
      } else if (position.takeProfit && high.gte(position.takeProfit)) {
        closeOut(new Decimal(position.takeProfit).mul(new Decimal(1).sub(slip)), candle.closeTime, 'take_profit', i);
      }
    }

    // 2) Strategy decision on the bar close.
    const decision = strategy({ i, candle, history: klines.slice(0, i + 1), position, equity: markEquity(candle.close).toNumber() });

    if (position && decision.type === 'EXIT') {
      closeOut(new Decimal(candle.close).mul(new Decimal(1).sub(slip)), candle.closeTime, decision.reason ?? 'strategy_exit', i);
    } else if (!position && decision.type === 'ENTER') {
      const price = new Decimal(candle.close).mul(new Decimal(1).add(slip));
      const sizeFraction = decision.sizeFraction !== undefined ? new Decimal(decision.sizeFraction) : defaultSize;
      // Cap so the notional plus its buy fee can't exceed available cash (a 100% size + fee would
      // otherwise overdraw the account).
      const maxAffordable = cash.div(new Decimal(1).add(feeBuy));
      const allocation = Decimal.min(cash.mul(sizeFraction), maxAffordable);
      const quantity = price.gt(0) ? allocation.div(price) : new Decimal(0);
      if (quantity.gt(0)) {
        const notional = price.mul(quantity);
        cash = cash.sub(notional).sub(notional.mul(feeBuy));
        position = {
          entryTime: candle.openTime,
          entryPrice: price.toFixed(8),
          quantity: quantity.toFixed(8),
          stopLoss: decision.stopLoss !== undefined ? new Decimal(decision.stopLoss).toFixed(8) : null,
          takeProfit: decision.takeProfit !== undefined ? new Decimal(decision.takeProfit).toFixed(8) : null,
          reason: decision.reason ?? 'strategy_entry',
          highWaterClose: price.toFixed(8),
          trailStopPct: decision.trailStopPct ?? null,
        };
      }
    }

    // Ratchet the trailing stop at the bar close (using only data through this bar — no lookahead, as
    // the next bar's intrabar SL check is what consumes the updated stop).
    if (position && position.trailStopPct !== null) {
      const hw = Decimal.max(position.highWaterClose, candle.close);
      position.highWaterClose = hw.toFixed(8);
      const trailed = hw.mul(new Decimal(1).sub(position.trailStopPct));
      if (position.stopLoss === null || trailed.gt(position.stopLoss)) {
        position.stopLoss = trailed.toFixed(8);
      }
    }

    equityCurve.push({ time: candle.openTime, equity: markEquity(candle.close).toFixed(8) });
  }

  // Close any position still open at the end, at the last close, then mark the final equity point to
  // realized cash so finalEquity == starting + sum(net PnL) (the last exit's fee is reflected).
  if (position && klines.length > 0) {
    const last = klines[klines.length - 1]!;
    closeOut(new Decimal(last.close).mul(new Decimal(1).sub(slip)), last.closeTime, 'end_of_data', klines.length - 1);
    if (equityCurve.length > 0) equityCurve[equityCurve.length - 1]!.equity = cash.toFixed(8);
  }

  // Once flat, realized equity == cash.
  const finalEquity = position === null ? cash : new Decimal(equityCurve[equityCurve.length - 1]?.equity ?? config.startingCapital);
  return {
    trades,
    equityCurve,
    startingEquity: new Decimal(config.startingCapital).toFixed(8),
    finalEquity: finalEquity.toFixed(8),
  };
}
