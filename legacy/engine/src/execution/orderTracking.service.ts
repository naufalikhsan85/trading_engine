import { Decimal } from 'decimal.js';
import type { Exchange } from '../exchange/exchange.interface.js';
import type { AuditLogsRepository } from '../db/repositories/auditLogsRepository.js';
import type { FillsRepository } from '../db/repositories/fillsRepository.js';
import type { OrdersRepository } from '../db/repositories/ordersRepository.js';
import type { PositionsRepository } from '../db/repositories/positionsRepository.js';
import type { TradeJournalRepository } from '../db/repositories/tradeJournalRepository.js';
import type { Order } from '../db/schema/index.js';
import type { TelegramService } from '../notifications/telegram.service.js';
import { QUOTE_ASSET } from '../portfolio/constants.js';
import type { ExchangeName } from '../shared/enums/exchange.js';
import { logger } from '../shared/utils/logger.js';
import type { PositionManagerService } from './position.service.js';
import { ORDER_STALE_MS } from './constants.js';
import { mapExchangeOrderStatus } from './scoring.js';

interface OrderMetadata {
  opportunityScore?: string;
  safetyScore?: string;
  confidenceScore?: string;
  reasons?: string[];
  closePositionId?: number;
}

/** T055: polls live exchanges for PLACED/PARTIAL order status and reconciles fills, positions and the trade journal. */
export class OrderTrackingService {
  private readonly exchanges: Record<ExchangeName, Exchange>;

  constructor(
    exchanges: Exchange[],
    private readonly ordersRepository: OrdersRepository,
    private readonly fillsRepository: FillsRepository,
    private readonly positionsRepository: PositionsRepository,
    private readonly positionManager: PositionManagerService,
    private readonly tradeJournalRepository: TradeJournalRepository,
    private readonly auditLogsRepository: AuditLogsRepository,
    private readonly telegram: TelegramService,
  ) {
    this.exchanges = Object.fromEntries(exchanges.map((e) => [e.name, e])) as Record<ExchangeName, Exchange>;
  }

  async syncOpenOrders(now: Date): Promise<void> {
    const placed = await this.ordersRepository.listByStatus('PLACED');
    const partial = await this.ordersRepository.listByStatus('PARTIAL');

    for (const order of [...placed, ...partial]) {
      if (!order.exchangeOrderId) continue;

      try {
        await this.syncOrder(order, now);
      } catch (err) {
        logger.error({ err, orderId: order.id }, 'Failed to sync order status');
      }
    }
  }

  private async syncOrder(order: Order, now: Date): Promise<void> {
    const exchange = order.exchange as ExchangeName;
    const remoteStatus = await this.exchanges[exchange].getOrderStatus(
      order.symbol,
      order.exchangeOrderId as string,
      order.side,
    );

    const newStatus = mapExchangeOrderStatus(remoteStatus.status, remoteStatus.filledQuantity, order.quantity);
    const newlyFilled = new Decimal(remoteStatus.filledQuantity).sub(order.filledQuantity);

    if (newStatus === order.status && newlyFilled.lte(0)) return;

    // K2: use the actual average fill price the exchange reports, not the limit price we sent — a
    // marketable order can fill at a different price, and PnL/fees must reflect what really happened.
    const fillPrice = remoteStatus.avgFillPrice ?? order.price;

    await this.ordersRepository.update(order.id, {
      status: newStatus,
      filledQuantity: remoteStatus.filledQuantity,
    });
    logger.info({ orderId: order.id, status: newStatus, filledQuantity: remoteStatus.filledQuantity }, 'Order status updated');

    if (newlyFilled.gt(0)) {
      await this.fillsRepository.create({
        mode: order.mode,
        exchange,
        exchangeTradeId: order.exchangeOrderId,
        orderId: order.id,
        symbol: order.symbol,
        side: order.side,
        price: fillPrice,
        quantity: newlyFilled.toFixed(8),
        feeAsset: QUOTE_ASSET[exchange],
        executedAt: now,
      });
    }

    if (newStatus !== 'FILLED') {
      // Cancel orders that linger unfilled/partially filled past the timeout so capital isn't tied up
      // and partial holdings don't go untracked.
      if ((newStatus === 'PLACED' || newStatus === 'PARTIAL') && this.isStale(order, now)) {
        await this.cancelStaleOrder(order, remoteStatus.filledQuantity, fillPrice, now);
      }
      return;
    }

    const metadata = (order.metadataJson ?? {}) as OrderMetadata;

    if (order.side === 'BUY' && metadata.opportunityScore !== undefined) {
      await this.openPositionFromOrder(order, metadata, fillPrice, now);
    } else if (order.side === 'SELL' && metadata.closePositionId !== undefined) {
      await this.closePositionFromOrder(order, metadata.closePositionId, fillPrice, now);
    }
  }

  private isStale(order: Order, now: Date): boolean {
    return now.getTime() - new Date(order.createdAt).getTime() > ORDER_STALE_MS;
  }

  /**
   * Cancels a lingering order and reconciles what actually filled:
   *  - BUY with a partial fill → open a position for the filled quantity (the real holding).
   *  - SELL exit with nothing filled → return the position to OPEN so the exit re-attempts.
   *  - SELL exit with a partial fill → flag for manual review (partial-close accounting is out of scope).
   */
  private async cancelStaleOrder(order: Order, filledQuantity: string, fillPrice: string, now: Date): Promise<void> {
    const exchange = order.exchange as ExchangeName;
    try {
      await this.exchanges[exchange].cancelOrder(order.symbol, order.exchangeOrderId as string, order.side);
    } catch (err) {
      logger.error({ err, orderId: order.id }, 'Failed to cancel stale order, will retry next cycle');
      return;
    }

    const filled = new Decimal(filledQuantity);
    await this.ordersRepository.updateStatus(order.id, 'CANCELLED', filled.toFixed(8));
    logger.warn({ orderId: order.id, filled: filled.toFixed(8) }, 'Cancelled stale order');

    const metadata = (order.metadataJson ?? {}) as OrderMetadata;

    if (order.side === 'BUY' && metadata.opportunityScore !== undefined && filled.gt(0)) {
      await this.openPositionFromOrder({ ...order, quantity: filled.toFixed(8) }, metadata, fillPrice, now);
      return;
    }

    if (order.side === 'SELL' && metadata.closePositionId !== undefined) {
      const position = await this.positionsRepository.findById(metadata.closePositionId);
      if (!position) return;
      if (filled.lte(0)) {
        await this.positionsRepository.update(position.id, { status: 'OPEN' }); // re-arm for re-exit
      } else {
        logger.warn(
          { positionId: position.id, filled: filled.toFixed(8) },
          'Stale SELL exit partially filled — needs manual review',
        );
      }
    }
  }

  private async openPositionFromOrder(
    order: Order,
    metadata: OrderMetadata,
    fillPrice: string,
    now: Date,
  ): Promise<void> {
    const position = await this.positionManager.openPosition({
      mode: order.mode,
      exchange: order.exchange,
      symbol: order.symbol,
      side: 'BUY',
      entryPrice: fillPrice,
      quantity: order.quantity,
      status: 'OPEN',
      openedAt: now,
    });

    await this.tradeJournalRepository.create({
      mode: order.mode,
      positionId: position.id,
      exchange: order.exchange,
      symbol: order.symbol,
      opportunityScore: metadata.opportunityScore ?? '0',
      safetyScore: metadata.safetyScore ?? '0',
      confidenceScore: metadata.confidenceScore ?? '0',
      reasonJson: { reasons: metadata.reasons ?? [] },
    });

    await this.auditLogsRepository.create({
      eventType: 'POSITION_OPENED',
      entityType: 'position',
      entityId: position.id.toString(),
      message: `Opened ${order.exchange} ${order.symbol} position at ${fillPrice} (order ${order.id} filled)`,
      metadataJson: metadata as Record<string, unknown>,
    });
    await this.telegram.sendMessage(`Position Opened: ${order.exchange} ${order.symbol} at ${fillPrice} (qty ${order.quantity})`);
  }

  private async closePositionFromOrder(
    order: Order,
    positionId: number,
    fillPrice: string,
    now: Date,
  ): Promise<void> {
    const position = await this.positionsRepository.findById(positionId);
    if (!position) {
      logger.error({ orderId: order.id, positionId }, 'Cannot close position: not found');
      return;
    }

    const closed = await this.positionManager.closePosition(position, fillPrice, now);

    await this.auditLogsRepository.create({
      eventType: 'POSITION_CLOSED',
      entityType: 'position',
      entityId: closed.id.toString(),
      message: `Closed ${closed.exchange} ${closed.symbol} position at ${fillPrice} (order ${order.id} filled)`,
      metadataJson: { realizedPnl: closed.realizedPnl },
    });
    await this.telegram.sendMessage(
      `Position Closed: ${closed.exchange} ${closed.symbol} at ${fillPrice} (PnL: ${closed.realizedPnl})`,
    );
  }
}
