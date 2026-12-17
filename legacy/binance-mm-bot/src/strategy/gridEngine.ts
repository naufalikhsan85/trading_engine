import { Decimal } from 'decimal.js';
import type { Exchange } from '../exchange/Exchange.js';
import type { BookTicker, ExecutionReportEvent, ExchangeOrder, Side, Strategy } from '../types.js';
import { OrderManager } from '../core/orderManager.js';
import { TieredRiskManager } from './tieredRiskManager.js';
import { Ledger } from '../core/ledger.js';
import { config } from '../config.js';
import { logger } from '../logger.js';

interface LevelKey {
  side: Side;
  levelIndex: number;
}

export function levelKeyId(side: Side, levelIndex: number): string {
  return `${side}:${levelIndex}`;
}

export function makeClientOrderId(symbol: string, side: Side, levelIndex: number, generation: number): string {
  return `gb_${symbol}_${side[0]}_${levelIndex}_${generation}`.slice(0, 36);
}

export function parseClientOrderId(clientOrderId: string): LevelKey | null {
  const parts = clientOrderId.split('_');
  if (parts.length < 5 || parts[0] !== 'gb') return null;
  const side: Side = parts[2] === 'B' ? 'BUY' : 'SELL';
  const levelIndex = Number(parts[3]);
  if (Number.isNaN(levelIndex)) return null;
  return { side, levelIndex };
}

/**
 * Symmetric grid around the mid price: GRID_LEVELS buy levels below mid and
 * GRID_LEVELS sell levels above mid, spaced GRID_SPACING_PCT apart, all LIMIT_MAKER.
 * Inventory skew shifts the center price to lean the bot toward reducing inventory.
 * On fill, immediately places an offsetting order one grid step away to capture the spread.
 */
export class GridEngine implements Strategy {
  readonly id = 'grid';
  readonly exchange: string;
  private activeLevels = new Map<string, string>(); // levelKeyId -> clientOrderId
  private generation = Date.now();
  private refreshing = false;

  constructor(
    private exchangeAdapter: Exchange,
    private orderManager: OrderManager,
    private riskManager: TieredRiskManager,
    private ledger: Ledger,
    readonly symbol: string,
    exchangeName = 'binance',
  ) {
    this.exchange = exchangeName;
    this.orderManager.onFill((event, order) => {
      this.onFill(event, order).catch((err) => logger.error({ component: 'grid', err }, 'onFill failed'));
    });
  }

  async onBookTicker(ticker: BookTicker): Promise<void> {
    if (ticker.symbol !== this.symbol) return;
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      await this.refreshGrid(ticker);
    } catch (err) {
      logger.error({ component: 'grid', symbol: this.symbol, err }, 'refreshGrid failed');
    } finally {
      this.refreshing = false;
    }
  }

  private async refreshGrid(ticker: BookTicker): Promise<void> {
    await this.riskManager.checkDrawdown();
    if (this.riskManager.isTradingDisabled()) return;

    const mid = ticker.bestBid.plus(ticker.bestAsk).dividedBy(2);
    const spacing = new Decimal(config.gridSpacingPct);
    const qty = new Decimal(config.orderQtyBase);

    const inventoryQuote = await this.riskManager.getInventoryQuote(this.symbol, mid);
    // skew in [-1, 1]: positive => long inventory => shift center down to favor selling
    const skewRatio = Decimal.min(1, Decimal.max(-1, inventoryQuote.dividedBy(config.maxInventoryQuote)));
    const center = mid.times(new Decimal(1).minus(skewRatio.times(spacing)));

    for (const side of ['BUY', 'SELL'] as Side[]) {
      for (let i = 1; i <= config.gridLevels; i++) {
        const key = levelKeyId(side, i);
        if (this.activeLevels.has(key)) continue;

        const offset = spacing.times(i);
        const price = side === 'BUY' ? center.times(new Decimal(1).minus(offset)) : center.times(new Decimal(1).plus(offset));
        const notional = price.times(qty);

        const ok = await this.riskManager.canPlaceOrder(this.id, this.symbol, mid, side === 'BUY' ? notional : new Decimal(0));
        if (!ok) continue;

        const clientOrderId = makeClientOrderId(this.symbol, side, i, this.generation);
        try {
          const order = await this.orderManager.placeOrder({
            symbol: this.symbol,
            side,
            price,
            qty,
            clientOrderId,
          });
          this.activeLevels.set(key, order.clientOrderId);
        } catch (err) {
          logger.warn({ component: 'grid', symbol: this.symbol, side, level: i, err }, 'failed to place grid level');
        }
      }
    }
  }

  async onFill(event: ExecutionReportEvent, order: ExchangeOrder): Promise<void> {
    if (event.symbol !== this.symbol) return;

    const parsed = parseClientOrderId(event.clientOrderId);
    if (!parsed) return;

    const key = levelKeyId(parsed.side, parsed.levelIndex);
    if (this.activeLevels.get(key) === event.clientOrderId) {
      this.activeLevels.delete(key);
    }

    logger.info(
      { component: 'grid', symbol: this.symbol, side: event.side, price: event.lastExecutedPrice.toString(), qty: event.lastExecutedQty.toString() },
      'grid level filled',
    );

    // Place an offsetting order one grid step away to capture the spread.
    const spacing = new Decimal(config.gridSpacingPct);
    const offsetSide: Side = event.side === 'BUY' ? 'SELL' : 'BUY';
    const offsetPrice =
      offsetSide === 'SELL'
        ? event.lastExecutedPrice.times(new Decimal(1).plus(spacing))
        : event.lastExecutedPrice.times(new Decimal(1).minus(spacing));

    const mid = order.price; // best-effort reference price for risk check
    const notional = offsetPrice.times(event.lastExecutedQty);
    const ok = await this.riskManager.canPlaceOrder(this.id, this.symbol, mid, offsetSide === 'BUY' ? notional : new Decimal(0));
    if (!ok) return;

    const offsetClientOrderId = makeClientOrderId(this.symbol, offsetSide, parsed.levelIndex, ++this.generation);
    try {
      const placed = await this.orderManager.placeOrder({
        symbol: this.symbol,
        side: offsetSide,
        price: offsetPrice,
        qty: event.lastExecutedQty,
        clientOrderId: offsetClientOrderId,
      });
      this.activeLevels.set(levelKeyId(offsetSide, parsed.levelIndex), placed.clientOrderId);
    } catch (err) {
      logger.warn({ component: 'grid', symbol: this.symbol, err }, 'failed to place offsetting order');
    }
  }

  /** Sum of (price * remaining qty) for this strategy's currently open orders. */
  getActiveNotional(): Decimal {
    return this.orderManager
      .getOpenOrdersForSymbol(this.symbol)
      .reduce((acc, o) => acc.plus(o.price.times(o.qty.minus(o.executedQty))), new Decimal(0));
  }

  /** Cancel all open orders for this strategy's symbol. */
  async shutdown(): Promise<void> {
    await this.orderManager.cancelAll([this.symbol]);
  }
}
