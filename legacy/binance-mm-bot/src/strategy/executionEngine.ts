import { Decimal } from 'decimal.js';
import type { Exchange } from '../exchange/Exchange.js';
import type { ExchangeOrder, Side } from '../types.js';
import { OrderManager } from '../core/orderManager.js';
import { logger } from '../logger.js';

/**
 * Order placement for PositionManager (AOH_IMPLEMENTATION_PLAN.md §4.8). One
 * instance per exchange — dispatched to by exchange name from main.ts.
 */
export class ExecutionEngine {
  constructor(private exchange: Exchange, private orderManager: OrderManager) {}

  /** LIMIT_MAKER entry: qty = notional / refPrice. */
  async placeEntry(symbol: string, side: Side, notional: Decimal, refPrice: Decimal, clientOrderId: string): Promise<ExchangeOrder> {
    const qty = notional.dividedBy(refPrice);
    return this.orderManager.placeOrder({ symbol, side, price: refPrice, qty, clientOrderId });
  }

  /** LIMIT_MAKER exit at the target price. */
  async placeExit(symbol: string, side: Side, qty: Decimal, targetPrice: Decimal, clientOrderId: string): Promise<ExchangeOrder> {
    return this.orderManager.placeOrder({ symbol, side, price: targetPrice, qty, clientOrderId });
  }

  /**
   * Only called from hard-timeout / kill switch: prices the order to cross the
   * book immediately (LIMIT crossing best bid/ask) so the position is closed
   * without delay. NOTE: OrderManager places all live orders via the exchange's
   * maker-only path, so on Binance a crossing LIMIT_MAKER may be rejected
   * (-2010); this is a known V1 gap to revisit before PositionManager goes live
   * with DRY_RUN=false.
   */
  async emergencyExit(symbol: string, side: Side, qty: Decimal, clientOrderId: string): Promise<ExchangeOrder> {
    const depth = await this.exchange.getOrderbookDepth(symbol, 1);
    const crossingPrice = side === 'SELL' ? depth.bids[0]?.price : depth.asks[0]?.price;
    if (!crossingPrice) {
      throw new Error(`emergencyExit: no opposite-side liquidity for ${symbol}`);
    }
    logger.warn({ component: 'execution', symbol, side, qty: qty.toString(), price: crossingPrice.toString() }, 'emergency exit');
    return this.orderManager.placeOrder({ symbol, side, price: crossingPrice, qty, clientOrderId });
  }
}
