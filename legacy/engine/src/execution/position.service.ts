import { Decimal } from 'decimal.js';
import type { PositionEventsRepository } from '../db/repositories/positionEventsRepository.js';
import type { PositionsRepository } from '../db/repositories/positionsRepository.js';
import type { NewPosition, Position } from '../db/schema/index.js';
import type { ExchangeName } from '../shared/enums/exchange.js';
import { QUOTE_ASSET } from '../portfolio/constants.js';
import { fxRateService } from '../portfolio/fxRate.service.js';
import { logger } from '../shared/utils/logger.js';
import { FEE_RATE_BUY, FEE_RATE_SELL } from './constants.js';

/** T053: opens, marks-to-market, and closes long spot positions. */
export class PositionManagerService {
  constructor(
    private readonly positionsRepository: PositionsRepository,
    private readonly positionEventsRepository: PositionEventsRepository,
  ) {}

  async openPosition(values: NewPosition): Promise<Position> {
    const position = await this.positionsRepository.create(values);
    await this.positionEventsRepository.create({
      positionId: position.id,
      eventType: 'OPENED',
      message: `Position opened: ${position.exchange} ${position.symbol} ${position.quantity} @ ${position.entryPrice}`,
    });
    logger.info({ positionId: position.id, symbol: position.symbol }, 'Position Opened');
    return position;
  }

  /** Marks an open position to market using the current price (long-only: unrealizedPnl = (price - entry) * qty). */
  async updateUnrealizedPnl(position: Position, currentPrice: string): Promise<Position> {
    const unrealizedPnl = new Decimal(currentPrice).sub(position.entryPrice).mul(position.quantity);
    const updated = await this.positionsRepository.update(position.id, {
      unrealizedPnl: unrealizedPnl.toFixed(8),
    });
    return updated ?? position;
  }

  async closePosition(position: Position, exitPrice: string, now: Date): Promise<Position> {
    const grossPnl = new Decimal(exitPrice).sub(position.entryPrice).mul(position.quantity);
    // Deduct taker fees on both the entry and exit notional so realized PnL reflects true net profit.
    // Buy/sell fee rates can differ (e.g. Indodax IDR market has a sell-side tax), so apply each
    // leg's rate to its own notional.
    const exchange = position.exchange as ExchangeName;
    const entryNotional = new Decimal(position.entryPrice).mul(position.quantity);
    const exitNotional = new Decimal(exitPrice).mul(position.quantity);
    const fees = entryNotional.mul(FEE_RATE_BUY[exchange] ?? 0).add(exitNotional.mul(FEE_RATE_SELL[exchange] ?? 0));
    const realizedPnl = grossPnl.sub(fees);

    // Freeze the realized PnL in USDT at the close-time FX rate so portfolio equity doesn't drift
    // with later USDT/IDR moves. Binance is already USDT-quoted; Indodax PnL is IDR.
    const realizedPnlUsdt =
      QUOTE_ASSET[exchange] === 'USDT'
        ? realizedPnl
        : realizedPnl.div(await fxRateService.getIdrPerUsdt());

    const updated = await this.positionsRepository.update(position.id, {
      status: 'CLOSED',
      exitPrice,
      realizedPnl: realizedPnl.toFixed(8),
      realizedPnlUsdt: realizedPnlUsdt.toFixed(8),
      unrealizedPnl: '0',
      closedAt: now,
    });
    if (!updated) throw new Error(`Failed to close position ${position.id}`);

    await this.positionEventsRepository.create({
      positionId: position.id,
      eventType: 'CLOSED',
      message: `Position closed: ${position.exchange} ${position.symbol} ${position.quantity} @ ${exitPrice} (realized PnL ${realizedPnl.toFixed(8)})`,
    });
    logger.info(
      { positionId: position.id, symbol: position.symbol, realizedPnl: realizedPnl.toFixed(8) },
      'Position Closed',
    );
    return updated;
  }
}
