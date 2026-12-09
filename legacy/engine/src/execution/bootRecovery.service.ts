import type { Exchange } from '../exchange/exchange.interface.js';
import type { OrdersRepository } from '../db/repositories/ordersRepository.js';
import type { ExchangeName } from '../shared/enums/exchange.js';
import { logger } from '../shared/utils/logger.js';

/**
 * Runs once at startup to recover orders left in PENDING after a crash. A PENDING row means the DB
 * write happened but the process may have died around the exchange call, so we don't know whether
 * the order actually reached the exchange. Using the client order id we ask the exchange:
 *  - found  → it WAS placed; link the exchange id and set PLACED so OrderTracking reconciles fills.
 *  - missing→ it never reached the exchange; mark FAILED so it doesn't linger or get retried blindly.
 * This closes the orphan-order / double-buy window (Q11/Q14).
 */
export class BootRecoveryService {
  private readonly exchanges: Record<ExchangeName, Exchange>;

  constructor(
    exchanges: Exchange[],
    private readonly ordersRepository: OrdersRepository,
  ) {
    this.exchanges = Object.fromEntries(exchanges.map((e) => [e.name, e])) as Record<ExchangeName, Exchange>;
  }

  async recover(): Promise<void> {
    const pending = await this.ordersRepository.listByStatus('PENDING');
    if (pending.length === 0) return;

    logger.info({ count: pending.length }, 'Boot recovery: reconciling PENDING orders');

    for (const order of pending) {
      try {
        if (order.mode === 'PAPER') continue; // paper orders are created already FILLED, never PENDING

        if (!order.clientOrderId) {
          // No idempotency key to look it up; can't safely recover, so fail it rather than risk a retry.
          await this.ordersRepository.updateStatus(order.id, 'FAILED');
          continue;
        }

        const exchange = this.exchanges[order.exchange as ExchangeName];
        const lookup = exchange.getOrderByClientId;
        if (!lookup) continue; // exchange can't look up by client id; leave for manual review

        const remote = await lookup.call(exchange, order.symbol, order.clientOrderId, order.side);
        if (!remote) {
          logger.warn({ orderId: order.id }, 'Boot recovery: PENDING order never reached exchange, marking FAILED');
          await this.ordersRepository.updateStatus(order.id, 'FAILED');
          continue;
        }

        logger.info(
          { orderId: order.id, exchangeOrderId: remote.exchangeOrderId },
          'Boot recovery: recovered orphan order, linking and handing off to OrderTracking',
        );
        await this.ordersRepository.update(order.id, {
          exchangeOrderId: remote.exchangeOrderId ?? null,
          status: 'PLACED', // OrderTracking will reconcile the true fill state on its next cycle
        });
      } catch (err) {
        logger.error({ err, orderId: order.id }, 'Boot recovery: failed to reconcile order');
      }
    }
  }
}
