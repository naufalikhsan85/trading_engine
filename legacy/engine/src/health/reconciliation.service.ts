import { Decimal } from 'decimal.js';
import type { Exchange } from '../exchange/exchange.interface.js';
import type { BalancesRepository } from '../db/repositories/balancesRepository.js';
import type { BotStateRepository } from '../db/repositories/botStateRepository.js';
import type { OrdersRepository } from '../db/repositories/ordersRepository.js';
import type { PositionsRepository } from '../db/repositories/positionsRepository.js';
import type { ReconciliationLogsRepository } from '../db/repositories/reconciliationLogsRepository.js';
import type { SystemEventsRepository } from '../db/repositories/systemEventsRepository.js';
import type { TelegramService } from '../notifications/telegram.service.js';
import { mapExchangeOrderStatus } from '../execution/scoring.js';
import { logger } from '../shared/utils/logger.js';
import { extractBaseAsset } from './reconciliation.helpers.js';

/** Open positions may run a small balance below their recorded quantity due to trading fees. */
const POSITION_TOLERANCE_PCT = 1;

interface OrderMismatch {
  orderId: number;
  localStatus: string;
  remoteStatus?: string;
  error?: string;
}

interface PositionMismatch {
  asset: string;
  required: string;
  available: string;
}

/** T057-T059: periodically compares local order/balance/position state against each exchange. */
export class ReconciliationEngineService {
  constructor(
    private readonly exchanges: Exchange[],
    private readonly ordersRepository: OrdersRepository,
    private readonly positionsRepository: PositionsRepository,
    private readonly balancesRepository: BalancesRepository,
    private readonly reconciliationLogsRepository: ReconciliationLogsRepository,
    private readonly botStateRepository: BotStateRepository,
    private readonly systemEventsRepository: SystemEventsRepository,
    private readonly telegram: TelegramService,
  ) {}

  async run(now: Date): Promise<void> {
    for (const exchange of this.exchanges) {
      await this.reconcileOrders(exchange);
      await this.reconcileBalancesAndPositions(exchange, now);
    }
  }

  /** T057: compares each open order's local status against the exchange's reported status. */
  private async reconcileOrders(exchange: Exchange): Promise<void> {
    const [placed, partial] = await Promise.all([
      this.ordersRepository.listByStatus('PLACED'),
      this.ordersRepository.listByStatus('PARTIAL'),
    ]);
    const openOrders = [...placed, ...partial].filter(
      (order) => order.exchange === exchange.name && order.exchangeOrderId,
    );

    const mismatches: OrderMismatch[] = [];
    for (const order of openOrders) {
      try {
        const remote = await exchange.getOrderStatus(order.symbol, order.exchangeOrderId as string, order.side);
        const remoteStatus = mapExchangeOrderStatus(remote.status, remote.filledQuantity, order.quantity);
        if (remoteStatus !== order.status) {
          mismatches.push({ orderId: order.id, localStatus: order.status, remoteStatus });
        }
      } catch (err) {
        mismatches.push({
          orderId: order.id,
          localStatus: order.status,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    await this.reconciliationLogsRepository.create({
      exchange: exchange.name,
      status: mismatches.length === 0 ? 'SUCCESS' : 'WARNING',
      details: { type: 'ORDERS', checked: openOrders.length, mismatches },
    });

    if (mismatches.length > 0) {
      logger.warn({ exchange: exchange.name, mismatches }, 'Order reconciliation found mismatches');
    }
  }

  /** T058-T059: snapshots exchange balances and verifies they cover all open position quantities. */
  private async reconcileBalancesAndPositions(exchange: Exchange, now: Date): Promise<void> {
    let exchangeBalances;
    try {
      exchangeBalances = await exchange.getBalances();
    } catch (err) {
      await this.reconciliationLogsRepository.create({
        exchange: exchange.name,
        status: 'FAILED',
        details: { type: 'BALANCES', error: err instanceof Error ? err.message : String(err) },
      });
      logger.error({ err, exchange: exchange.name }, 'Balance reconciliation failed');
      return;
    }

    for (const balance of exchangeBalances) {
      await this.balancesRepository.create({
        exchange: exchange.name,
        asset: balance.asset,
        available: balance.free,
        locked: balance.locked,
        total: new Decimal(balance.free).add(balance.locked).toFixed(8),
        snapshotTime: now,
      });
    }

    await this.reconciliationLogsRepository.create({
      exchange: exchange.name,
      status: 'SUCCESS',
      details: { type: 'BALANCES', assets: exchangeBalances.length },
    });

    // Only LIVE positions correspond to real holdings on the exchange; paper positions are virtual
    // and must never be reconciled against real balances (they would always appear as a shortfall).
    const requiredByAsset = new Map<string, Decimal>();
    for (const position of await this.positionsRepository.listOpen('LIVE')) {
      if (position.exchange !== exchange.name) continue;
      const asset = extractBaseAsset(exchange.name, position.symbol);
      requiredByAsset.set(asset, (requiredByAsset.get(asset) ?? new Decimal(0)).add(position.quantity));
    }

    const mismatches: PositionMismatch[] = [];
    for (const [asset, required] of requiredByAsset) {
      const balance = exchangeBalances.find((b) => b.asset.toUpperCase() === asset);
      const available = balance ? new Decimal(balance.free).add(balance.locked) : new Decimal(0);
      const tolerance = required.mul(POSITION_TOLERANCE_PCT).div(100);
      if (available.lt(required.sub(tolerance))) {
        mismatches.push({ asset, required: required.toFixed(8), available: available.toFixed(8) });
      }
    }

    const positionStatus = mismatches.length === 0 ? 'SUCCESS' : 'FAILED';
    await this.reconciliationLogsRepository.create({
      exchange: exchange.name,
      status: positionStatus,
      details: { type: 'POSITIONS', mismatches },
    });

    if (positionStatus === 'FAILED') {
      logger.error({ exchange: exchange.name, mismatches }, 'Reconciliation Failed');
      await this.systemEventsRepository.create({
        level: 'CRITICAL',
        source: 'reconciliation',
        message: `Position reconciliation failed for ${exchange.name}`,
        metadataJson: { mismatches },
      });
      await this.botStateRepository.update({
        isPaused: true,
        pauseReason: `Position reconciliation failed for ${exchange.name}`,
      });
      await this.telegram.sendMessage(`Reconciliation Failed: positions for ${exchange.name} do not match exchange balances. Bot paused.`);
    }
  }
}
