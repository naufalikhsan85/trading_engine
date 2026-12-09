import { Decimal } from 'decimal.js';
import type { Exchange } from '../exchange/Exchange.js';
import type { ExchangeOrder, ExecutionReportEvent, OrderIntent } from '../types.js';
import { Ledger } from './ledger.js';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { metrics } from '../metrics.js';

export type FillCb = (event: ExecutionReportEvent, order: ExchangeOrder) => void;

/**
 * Single source of truth for open order state. Places/cancels idempotently via
 * newClientOrderId, reconciles state from executionReport events, and writes
 * everything to the ledger. In DRY_RUN mode, orders are simulated (no REST calls).
 */
export class OrderManager {
  private openOrders = new Map<string, ExchangeOrder>();
  private fillCbs: FillCb[] = [];
  private dryRunOrderIdSeq = 1;

  constructor(private exchange: Exchange, private ledger: Ledger, private dryRun: boolean = config.dryRun) {}

  onFill(cb: FillCb): void {
    this.fillCbs.push(cb);
  }

  getOpenOrder(clientOrderId: string): ExchangeOrder | undefined {
    return this.openOrders.get(clientOrderId);
  }

  getOpenOrdersForSymbol(symbol: string): ExchangeOrder[] {
    return [...this.openOrders.values()].filter((o) => o.symbol === symbol);
  }

  async placeOrder(intent: OrderIntent): Promise<ExchangeOrder> {
    let order: ExchangeOrder;
    const startedAt = Date.now();

    if (this.dryRun) {
      const { price, qty } = await this.exchange.roundOrder(intent);
      order = {
        symbol: intent.symbol,
        side: intent.side,
        price,
        qty,
        executedQty: new Decimal(0),
        clientOrderId: intent.clientOrderId,
        orderId: this.dryRunOrderIdSeq++,
        status: 'NEW',
        type: 'LIMIT_MAKER',
      };
      logger.info(
        { component: 'order', dryRun: true, clientOrderId: order.clientOrderId, symbol: order.symbol, side: order.side, price: order.price.toString(), qty: order.qty.toString() },
        'simulated LIMIT_MAKER order (DRY_RUN)',
      );
    } else {
      order = await this.exchange.placeMakerOrder(intent);
    }

    this.openOrders.set(order.clientOrderId, order);
    await this.ledger.recordOrder(order);
    metrics.ordersPlaced++;
    metrics.lastOrderLatencyMs = Date.now() - startedAt;
    return order;
  }

  async cancelOrder(symbol: string, clientOrderId: string): Promise<void> {
    if (!this.dryRun) {
      await this.exchange.cancelOrder(symbol, clientOrderId);
    } else {
      logger.info({ component: 'order', dryRun: true, clientOrderId }, 'simulated cancel (DRY_RUN)');
    }
    this.openOrders.delete(clientOrderId);
    await this.ledger.updateOrderStatus(clientOrderId, 'CANCELED');
  }

  async cancelAll(symbols: string[]): Promise<void> {
    for (const symbol of symbols) {
      if (!this.dryRun) {
        await this.exchange.cancelAllOrders(symbol);
      }
      const clientOrderIds = this.getOpenOrdersForSymbol(symbol).map((o) => o.clientOrderId);
      for (const id of clientOrderIds) {
        this.openOrders.delete(id);
        await this.ledger.updateOrderStatus(id, 'CANCELED');
      }
    }
  }

  /** Feed executionReport events from the exchange's user data stream. */
  async handleExecutionReport(event: ExecutionReportEvent): Promise<void> {
    const order = this.openOrders.get(event.clientOrderId);
    await this.ledger.updateOrderStatus(event.clientOrderId, event.status);

    if (event.status === 'FILLED' || event.status === 'PARTIALLY_FILLED') {
      await this.ledger.recordFill(event);
      metrics.ordersFilled++;
    }
    if (event.status === 'FILLED') {
      metrics.cyclesTotal++;
    }
    if (event.status === 'CANCELED') {
      metrics.ordersCancelled++;
    }

    if (event.status === 'FILLED' || event.status === 'CANCELED' || event.status === 'REJECTED' || event.status === 'EXPIRED') {
      this.openOrders.delete(event.clientOrderId);
    } else if (order) {
      order.status = event.status;
      order.executedQty = event.qty;
    }

    if (event.status === 'FILLED' || event.status === 'PARTIALLY_FILLED') {
      const ref = order ?? {
        symbol: event.symbol,
        side: event.side,
        price: event.price,
        qty: event.qty,
        executedQty: event.qty,
        clientOrderId: event.clientOrderId,
        orderId: event.orderId,
        status: event.status,
        type: 'LIMIT_MAKER',
      };
      for (const cb of this.fillCbs) cb(event, ref);
    }
  }
}
