import { Decimal } from 'decimal.js';
import type { BookTicker, ExchangeOrder, ExecutionReportEvent, Position, RankedOpportunity, Strategy } from '../types.js';
import { OrderManager } from '../core/orderManager.js';
import { ExecutionEngine } from './executionEngine.js';
import { TieredRiskManager } from './tieredRiskManager.js';
import { Ledger } from '../core/ledger.js';
import { config } from '../config.js';
import { logger } from '../logger.js';

export function makePositionClientOrderId(symbol: string, leg: 'entry' | 'exit', openedAt: number): string {
  return `pm_${symbol}_${leg}_${openedAt}`.slice(0, 36);
}

/**
 * Single-position state machine (AOH_IMPLEMENTATION_PLAN.md §4.8):
 * OPEN -> (PARTIAL) -> FILLED -> EXITING -> CLOSED. Implements Strategy so it
 * can register exposure with TieredRiskManager and be cancelled by the kill switch.
 * Spot, long-only: entry is always BUY, exit is always SELL.
 */
export class PositionManager implements Strategy {
  readonly id: string;
  readonly symbol: string;
  readonly exchange: string;
  position: Position;

  private entryClientOrderId: string;
  private exitClientOrderId: string | null = null;
  private exitSpreadPct: Decimal;

  constructor(
    private orderManager: OrderManager,
    private execution: ExecutionEngine,
    private ledger: Ledger,
    rankedOpp: RankedOpportunity,
    notional: Decimal,
    private refPrice: Decimal,
  ) {
    const openedAt = Date.now();
    this.symbol = rankedOpp.symbol;
    this.exchange = rankedOpp.exchange;
    this.id = `position:${this.exchange}:${this.symbol}:${openedAt}`;
    this.entryClientOrderId = makePositionClientOrderId(this.symbol, 'entry', openedAt);

    // V1: exit spread is the larger of the target spread or 2x roundtrip fee (breakeven floor).
    this.exitSpreadPct = Decimal.max(new Decimal(config.targetSpreadPct), new Decimal(config.roundtripFeePct).times(2));

    this.position = {
      id: 0,
      exchange: this.exchange,
      symbol: this.symbol,
      side: 'BUY',
      status: 'OPEN',
      entryClientOrderId: this.entryClientOrderId,
      exitClientOrderId: null,
      entryPrice: null,
      qty: notional.dividedBy(refPrice),
      filledQty: new Decimal(0),
      openedAt,
      closedAt: null,
      realizedPnl: null,
      finalScoreAtEntry: rankedOpp.finalScore,
    };
  }

  /** Places the entry order and persists the initial position row. */
  async open(): Promise<void> {
    await this.execution.placeEntry(this.symbol, 'BUY', this.position.qty, this.refPrice, this.entryClientOrderId);
    this.position.id = await this.ledger.insertPosition({
      exchange: this.exchange,
      symbol: this.symbol,
      strategy: this.id,
      side: this.position.side,
      status: this.position.status,
      entryClientOrderId: this.entryClientOrderId,
      qty: this.position.qty,
      finalScoreAtEntry: this.position.finalScoreAtEntry,
    });
    logger.info({ component: 'position', id: this.id, qty: this.position.qty.toString(), refPrice: this.refPrice.toString() }, 'position opened');
  }

  async onBookTicker(_ticker: BookTicker): Promise<void> {
    // Re-pricing on timeout is handled by checkTimeout(); no per-tick action needed.
  }

  async onFill(event: ExecutionReportEvent, _order: ExchangeOrder): Promise<void> {
    if (event.symbol !== this.symbol) return;

    if (event.clientOrderId === this.entryClientOrderId) {
      this.position.filledQty = this.position.filledQty.plus(event.lastExecutedQty);

      if (event.status === 'FILLED') {
        this.position.status = 'FILLED';
        this.position.entryPrice = event.lastExecutedPrice;
        await this.ledger.updatePosition(this.position.id, {
          status: 'FILLED',
          entryPrice: this.position.entryPrice,
          filledQty: this.position.filledQty,
        });

        const targetPrice = this.position.entryPrice.times(new Decimal(1).plus(this.exitSpreadPct));
        this.exitClientOrderId = makePositionClientOrderId(this.symbol, 'exit', this.position.openedAt);
        try {
          await this.execution.placeExit(this.symbol, 'SELL', this.position.filledQty, targetPrice, this.exitClientOrderId);
          this.position.status = 'EXITING';
          this.position.exitClientOrderId = this.exitClientOrderId;
          await this.ledger.updatePosition(this.position.id, { status: 'EXITING', exitClientOrderId: this.exitClientOrderId });
        } catch (err) {
          logger.error({ component: 'position', id: this.id, err }, 'failed to place exit order');
        }
      } else if (event.status === 'PARTIALLY_FILLED') {
        this.position.status = 'PARTIAL';
        await this.ledger.updatePosition(this.position.id, { status: 'PARTIAL', filledQty: this.position.filledQty });
      }
      return;
    }

    if (this.exitClientOrderId && event.clientOrderId === this.exitClientOrderId && event.status === 'FILLED') {
      await this.closeFromExitFill(event.lastExecutedPrice, event.lastExecutedQty);
    }
  }

  private async closeFromExitFill(exitPrice: Decimal, exitQty: Decimal): Promise<void> {
    const entryPrice = this.position.entryPrice ?? new Decimal(0);
    this.position.realizedPnl = exitPrice.minus(entryPrice).times(exitQty);
    this.position.status = 'CLOSED';
    this.position.closedAt = Date.now();
    await this.ledger.updatePosition(this.position.id, {
      status: 'CLOSED',
      realizedPnl: this.position.realizedPnl,
      closedAt: this.position.closedAt,
    });
    logger.info({ component: 'position', id: this.id, realizedPnl: this.position.realizedPnl.toString() }, 'position closed');
  }

  /** Called by CapitalAllocator when this symbol drops out of the top-N / below the exit threshold. */
  async requestExit(reason: string): Promise<void> {
    logger.info({ component: 'position', id: this.id, reason }, 'exit requested');

    if (this.position.status === 'OPEN' || this.position.status === 'PARTIAL') {
      await this.orderManager.cancelOrder(this.symbol, this.entryClientOrderId).catch(() => {});
      this.position.status = 'CLOSED';
      this.position.closedAt = Date.now();
      await this.ledger.updatePosition(this.position.id, { status: 'CLOSED', closedAt: this.position.closedAt });
    } else if (this.position.status === 'FILLED') {
      await this.forceExit();
    }
    // EXITING: the exit order is already working at the target price; let it ride.
  }

  /** Soft timeout: log for now (re-pricing requires a fresh book ticker). Hard timeout: force-close. */
  async checkTimeout(now: number): Promise<void> {
    const holding = now - this.position.openedAt;

    if ((this.position.status === 'OPEN' || this.position.status === 'PARTIAL') && holding > config.positionTimeoutSoftMs) {
      logger.warn({ component: 'position', id: this.id, holdingMs: holding }, 'entry order soft timeout exceeded');
    }

    if (holding > config.positionTimeoutHardMs) {
      if (this.position.status === 'OPEN' || this.position.status === 'PARTIAL') {
        await this.orderManager.cancelOrder(this.symbol, this.entryClientOrderId).catch(() => {});
        this.position.status = 'CLOSED';
        this.position.closedAt = now;
        await this.ledger.updatePosition(this.position.id, { status: 'CLOSED', closedAt: now });
        logger.warn({ component: 'position', id: this.id }, 'entry hard timeout: cancelled, closing position');
      } else if (this.position.status === 'FILLED' || this.position.status === 'EXITING') {
        logger.warn({ component: 'position', id: this.id }, 'exit hard timeout: forcing emergency exit');
        await this.forceExit();
      }
    }
  }

  private async forceExit(): Promise<void> {
    if (this.exitClientOrderId) {
      await this.orderManager.cancelOrder(this.symbol, this.exitClientOrderId).catch(() => {});
    }
    const qty = this.position.filledQty;
    if (qty.gt(0)) {
      const emergencyClientOrderId = makePositionClientOrderId(this.symbol, 'exit', this.position.openedAt + 1);
      try {
        await this.execution.emergencyExit(this.symbol, 'SELL', qty, emergencyClientOrderId);
      } catch (err) {
        logger.error({ component: 'position', id: this.id, err }, 'emergency exit failed');
      }
    }
    this.position.status = 'CLOSED';
    this.position.closedAt = Date.now();
    await this.ledger.updatePosition(this.position.id, { status: 'CLOSED', closedAt: this.position.closedAt });
  }

  /** Notional currently committed: filled qty at entry price, or full target qty at refPrice if not yet filled. */
  getActiveNotional(): Decimal {
    const price = this.position.entryPrice ?? this.refPrice;
    return this.position.qty.times(price);
  }

  /** Cancel any open entry/exit orders for this position. */
  async shutdown(): Promise<void> {
    await this.orderManager.cancelOrder(this.symbol, this.entryClientOrderId).catch(() => {});
    if (this.exitClientOrderId) {
      await this.orderManager.cancelOrder(this.symbol, this.exitClientOrderId).catch(() => {});
    }
  }

  isClosed(): boolean {
    return this.position.status === 'CLOSED';
  }
}

/** Registry of active PositionManagers, keyed by `${exchange}:${symbol}`. */
export class PositionManagerPool {
  private positions = new Map<string, PositionManager>();

  constructor(
    private orderManagers: Map<string, OrderManager>,
    private executionEngines: Map<string, ExecutionEngine>,
    private ledger: Ledger,
    private riskManager: TieredRiskManager,
  ) {}

  has(exchange: string, symbol: string): boolean {
    return this.positions.has(`${exchange}:${symbol}`);
  }

  get(exchange: string, symbol: string): PositionManager | undefined {
    return this.positions.get(`${exchange}:${symbol}`);
  }

  getAll(): PositionManager[] {
    return [...this.positions.values()];
  }

  async openPosition(rankedOpp: RankedOpportunity, notional: Decimal, refPrice: Decimal): Promise<void> {
    const execution = this.executionEngines.get(rankedOpp.exchange);
    const orderManager = this.orderManagers.get(rankedOpp.exchange);
    if (!execution || !orderManager) {
      logger.warn({ component: 'positionPool', exchange: rankedOpp.exchange }, 'no ExecutionEngine/OrderManager for exchange, skipping');
      return;
    }
    const key = `${rankedOpp.exchange}:${rankedOpp.symbol}`;
    const pm = new PositionManager(orderManager, execution, this.ledger, rankedOpp, notional, refPrice);
    this.positions.set(key, pm);
    try {
      await pm.open();
    } catch (err) {
      this.positions.delete(key);
      logger.error({ component: 'positionPool', key, err }, 'failed to open position');
    }
  }

  async requestExit(exchange: string, symbol: string, reason: string): Promise<void> {
    await this.get(exchange, symbol)?.requestExit(reason);
  }

  async dispatchFill(event: ExecutionReportEvent, order: ExchangeOrder): Promise<void> {
    for (const pm of this.positions.values()) {
      await pm.onFill(event, order);
    }
    this.disposeClosed();
  }

  async checkTimeouts(now: number): Promise<void> {
    for (const pm of this.positions.values()) {
      await pm.checkTimeout(now);
    }
    this.disposeClosed();
  }

  private disposeClosed(): void {
    for (const [key, pm] of this.positions) {
      if (pm.isClosed()) {
        this.riskManager.unregisterExposure(pm.id, pm.symbol);
        this.positions.delete(key);
      }
    }
  }
}
