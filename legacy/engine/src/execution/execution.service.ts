import { Decimal } from 'decimal.js';
import type { Exchange } from '../exchange/exchange.interface.js';
import type { BotStateRepository } from '../db/repositories/botStateRepository.js';
import type { AuditLogsRepository } from '../db/repositories/auditLogsRepository.js';
import type { FillsRepository } from '../db/repositories/fillsRepository.js';
import type { MarketSnapshotsRepository } from '../db/repositories/marketSnapshotsRepository.js';
import type { OpportunitiesRepository } from '../db/repositories/opportunitiesRepository.js';
import type { OrdersRepository } from '../db/repositories/ordersRepository.js';
import type { PortfolioSnapshotsRepository } from '../db/repositories/portfolioSnapshotsRepository.js';
import type { PositionsRepository } from '../db/repositories/positionsRepository.js';
import type { RankingsRepository } from '../db/repositories/rankingsRepository.js';
import type { SettingsRepository } from '../db/repositories/settingsRepository.js';
import type { TradeJournalRepository } from '../db/repositories/tradeJournalRepository.js';
import type { Order, Position, Ranking } from '../db/schema/index.js';
import type { RiskEngineService } from '../risk/risk.service.js';
import { QUOTE_ASSET } from '../portfolio/constants.js';
import { fxRateService } from '../portfolio/fxRate.service.js';
import {
  EXIT_SCORE_BUFFER,
  exitBreakevenPct,
  MARKETABLE_SLIPPAGE_PCT,
  MAX_DEAD_ZONE_HOLDING_MS,
  MIN_HOLDING_MS,
  STOP_LOSS_PCT,
  TAKE_PROFIT_PCT,
} from './constants.js';
import type { TelegramService } from '../notifications/telegram.service.js';
import type { ExchangeName } from '../shared/enums/exchange.js';
import type { OrderSide } from '../shared/enums/orderSide.js';
import { modeFromPaperFlag, type TradingMode } from '../shared/enums/tradingMode.js';
import { generateClientOrderId } from '../shared/utils/ids.js';
import { logger } from '../shared/utils/logger.js';
import type { PositionManagerService } from './position.service.js';
import {
  buildEntryReasons,
  capitalSizingPct,
  meetsEntryCriteria,
  roundDownToStep,
  roundToTick,
  shouldExitPosition,
} from './scoring.js';
import type { ExchangeMarket } from '../shared/types/exchange.js';

const MARKET_CACHE_TTL_MS = 60 * 60 * 1000;

const MAX_RANKINGS_TO_CONSIDER = 20;

/** T052: evaluates rankings against Risk Manager limits and opens/closes positions accordingly. */
export class ExecutionEngineService {
  private readonly exchanges: Record<ExchangeName, Exchange>;
  private readonly marketCache = new Map<ExchangeName, { markets: Map<string, ExchangeMarket>; fetchedAt: number }>();

  constructor(
    exchanges: Exchange[],
    private readonly marketSnapshotsRepository: MarketSnapshotsRepository,
    private readonly opportunitiesRepository: OpportunitiesRepository,
    private readonly rankingsRepository: RankingsRepository,
    private readonly positionsRepository: PositionsRepository,
    private readonly positionManager: PositionManagerService,
    private readonly ordersRepository: OrdersRepository,
    private readonly fillsRepository: FillsRepository,
    private readonly tradeJournalRepository: TradeJournalRepository,
    private readonly portfolioSnapshotsRepository: PortfolioSnapshotsRepository,
    private readonly riskEngine: RiskEngineService,
    private readonly botStateRepository: BotStateRepository,
    private readonly settingsRepository: SettingsRepository,
    private readonly auditLogsRepository: AuditLogsRepository,
    private readonly telegram: TelegramService,
  ) {
    this.exchanges = Object.fromEntries(exchanges.map((e) => [e.name, e])) as Record<ExchangeName, Exchange>;
  }

  async run(now: Date): Promise<void> {
    const botState = await this.botStateRepository.get();
    // Liveness heartbeat: proves the execution loop (and software-side SL/TP) is alive this cycle.
    await this.botStateRepository.recordHeartbeat(now);
    const settings = await this.settingsRepository.findLatest();
    if (!settings) return;

    const mode = modeFromPaperFlag(settings.paperMode);

    // Protective exits (stop-loss / take-profit) MUST run even when the bot is paused by a circuit
    // breaker — otherwise a pause would leave open positions naked exactly when risk is highest.
    // When paused we run only price-based protective exits and block all new entries.
    await this.processExits(now, Number(settings.minScore), mode, botState.isPaused);
    if (botState.isPaused) return;

    await this.processEntries(now, {
      minScore: Number(settings.minScore),
      minConfidence: Number(settings.minConfidence),
      mode,
    });
  }

  /** Fetches exchange market filters (tickSize/stepSize/minNotional), cached per exchange. */
  private async getMarket(exchange: ExchangeName, symbol: string): Promise<ExchangeMarket | undefined> {
    const cached = this.marketCache.get(exchange);
    if (cached && Date.now() - cached.fetchedAt <= MARKET_CACHE_TTL_MS) {
      return cached.markets.get(symbol);
    }
    try {
      const markets = await this.exchanges[exchange].getMarkets();
      const map = new Map(markets.map((m) => [m.symbol, m]));
      this.marketCache.set(exchange, { markets: map, fetchedAt: Date.now() });
      return map.get(symbol);
    } catch (err) {
      logger.error({ err, exchange }, 'Failed to fetch markets for rounding');
      return cached?.markets.get(symbol);
    }
  }

  /**
   * Returns a marketable LIMIT price from the live order book: best ask (+buffer) for a BUY,
   * best bid (-buffer) for a SELL. Falls back to the given snapshot price if the book is unavailable.
   */
  private async getMarketablePrice(
    exchange: ExchangeName,
    symbol: string,
    side: OrderSide,
    fallbackPrice: string,
  ): Promise<Decimal> {
    try {
      const book = await this.exchanges[exchange].getOrderBook(symbol, 1);
      const top = side === 'BUY' ? book.asks[0]?.price : book.bids[0]?.price;
      if (top) {
        const base = new Decimal(top);
        const factor = side === 'BUY' ? 1 + MARKETABLE_SLIPPAGE_PCT : 1 - MARKETABLE_SLIPPAGE_PCT;
        return base.mul(factor);
      }
    } catch (err) {
      logger.error({ err, exchange, symbol }, 'Failed to fetch live order book, using snapshot price');
    }
    return new Decimal(fallbackPrice);
  }

  private async processExits(
    now: Date,
    minScore: number,
    mode: TradingMode,
    protectiveOnly = false,
  ): Promise<void> {
    const openPositions = await this.positionsRepository.listOpen(mode);

    for (const position of openPositions) {
      // A SELL order is already placed and pending for this position (live mode); avoid
      // placing a duplicate exit order while OrderTrackingService waits for it to fill.
      if (position.status === 'EXITING') continue;

      const [snapshot] = await this.marketSnapshotsRepository.listBySymbol(
        position.exchange as ExchangeName,
        position.symbol,
        1,
      );
      if (!snapshot) continue;

      await this.positionManager.updateUnrealizedPnl(position, snapshot.bid);

      const exitReason = await this.shouldExit(position, snapshot.bid, minScore, now, protectiveOnly);
      if (!exitReason) continue;

      logger.info({ positionId: position.id, symbol: position.symbol, exitReason }, 'Exiting position');
      await this.exitPosition(position, snapshot.bid, mode, now);
    }
  }

  /**
   * Decides whether to close a long position. Hard stop-loss / take-profit (price-based) fire at any
   * time; a score-based exit only fires after the minimum holding period and uses a hysteresis buffer
   * to avoid whipsaw around the entry threshold. Returns the exit reason, or null to hold.
   */
  private async shouldExit(
    position: Position,
    markPrice: string,
    minScore: number,
    now: Date,
    protectiveOnly = false,
  ): Promise<string | null> {
    const entry = new Decimal(position.entryPrice);
    if (entry.lte(0)) return null;
    const pnlPct = new Decimal(markPrice).sub(entry).div(entry).toNumber();

    if (pnlPct <= -STOP_LOSS_PCT) return 'stop_loss';
    if (pnlPct >= TAKE_PROFIT_PCT) return 'take_profit';

    // When paused, only the hard price-based stops above are allowed; score/stale exits (which are
    // about opportunity, not protection) are suspended until the operator resumes.
    if (protectiveOnly) return null;

    const heldMs = now.getTime() - new Date(position.openedAt).getTime();
    if (heldMs < MIN_HOLDING_MS) return null;

    const ranking = await this.rankingsRepository.findLatestBySymbol(
      position.exchange as ExchangeName,
      position.symbol,
    );
    if (ranking && shouldExitPosition(Number(ranking.finalScore), minScore - EXIT_SCORE_BUFFER)) {
      // Dead-zone: don't churn out of a position on score noise alone if the price move so far
      // wouldn't even cover round-trip fees + slippage - that would realize a pure-cost loss.
      const breakeven = exitBreakevenPct(position.exchange as ExchangeName);
      if (Math.abs(pnlPct) >= breakeven) {
        return 'score_exit';
      }
      // The position's thesis has soured but the price hasn't moved enough to clear costs.
      // Don't let it occupy a limited position slot forever - recycle the capital eventually.
      if (heldMs >= MAX_DEAD_ZONE_HOLDING_MS) {
        return 'stale_exit';
      }
    }
    return null;
  }

  private async exitPosition(position: Position, exitPrice: string, mode: TradingMode, now: Date): Promise<void> {
    const exchange = position.exchange as ExchangeName;
    const paperMode = mode === 'PAPER';

    if (!paperMode) {
      const market = await this.getMarket(exchange, position.symbol);
      // Use the live order book bid (-slippage) so the SELL is marketable and fills promptly.
      const livePrice = await this.getMarketablePrice(exchange, position.symbol, 'SELL', exitPrice);
      const sellPrice = market ? roundToTick(livePrice.toFixed(), market.tickSize) : livePrice.toFixed();
      const sellQuantity = market ? roundDownToStep(position.quantity, market.stepSize) : position.quantity;

      const clientOrderId = generateClientOrderId();
      const order = await this.ordersRepository.create({
        mode,
        exchange,
        symbol: position.symbol,
        side: 'SELL',
        price: sellPrice,
        quantity: sellQuantity,
        status: 'PENDING',
        clientOrderId,
        metadataJson: { closePositionId: position.id },
      });

      try {
        const placed = await this.exchanges[exchange].placeOrder({
          symbol: position.symbol,
          side: 'SELL',
          type: 'LIMIT',
          quantity: sellQuantity,
          price: sellPrice,
          clientOrderId,
        });
        await this.ordersRepository.update(order.id, { exchangeOrderId: placed.exchangeOrderId, status: 'PLACED' });
        await this.positionsRepository.update(position.id, { status: 'EXITING' });
      } catch (err) {
        logger.error({ err, exchange, symbol: position.symbol }, 'Failed to place exit order');
        await this.ordersRepository.updateStatus(order.id, 'REJECTED');
      }
      return;
    }

    const order = await this.ordersRepository.create({
      mode,
      exchange,
      symbol: position.symbol,
      side: 'SELL',
      price: exitPrice,
      quantity: position.quantity,
      status: 'FILLED',
      filledQuantity: position.quantity,
    });

    await this.fillsRepository.create({
      mode,
      exchange,
      orderId: order.id,
      symbol: position.symbol,
      side: 'SELL',
      price: exitPrice,
      quantity: position.quantity,
      feeAsset: QUOTE_ASSET[exchange],
      executedAt: now,
    });

    const closed = await this.positionManager.closePosition(position, exitPrice, now);

    await this.auditLogsRepository.create({
      eventType: 'POSITION_CLOSED',
      entityType: 'position',
      entityId: closed.id.toString(),
      message: `Closed ${closed.exchange} ${closed.symbol} position at ${exitPrice}`,
      metadataJson: { realizedPnl: closed.realizedPnl },
    });
    await this.telegram.sendMessage(
      `Position Closed: ${closed.exchange} ${closed.symbol} at ${exitPrice} (PnL: ${closed.realizedPnl})`,
    );
  }

  private async processEntries(
    now: Date,
    options: { minScore: number; minConfidence: number; mode: TradingMode },
  ): Promise<void> {
    const portfolioSnapshot = await this.portfolioSnapshotsRepository.findLatest(options.mode);
    if (!portfolioSnapshot) return;

    const topRankings = await this.rankingsRepository.listTop(MAX_RANKINGS_TO_CONSIDER);
    const openPositions = await this.positionsRepository.listOpen(options.mode);
    const pendingEntryOrders = await this.ordersRepository.listOpenBySide('BUY', options.mode);
    const openPairs = new Set([
      ...openPositions.map((p) => `${p.exchange}:${p.symbol}`),
      // Live BUY orders placed but not yet filled have no position row yet; exclude their pairs
      // too, otherwise the next cycle could place a duplicate entry order for the same symbol.
      ...pendingEntryOrders.map((o) => `${o.exchange}:${o.symbol}`),
    ]);

    for (const ranking of topRankings) {
      const key = `${ranking.exchange}:${ranking.symbol}`;
      if (openPairs.has(key)) continue;

      const scores = {
        finalScore: Number(ranking.finalScore),
        safetyScore: Number(ranking.safetyScore),
        confidenceScore: Number(ranking.confidenceScore),
      };
      if (!meetsEntryCriteria(scores, options)) continue;

      const sizingPct = capitalSizingPct(scores.finalScore);
      if (sizingPct === 0) continue;

      const exposure = await this.riskEngine.checkExposure();
      if (!exposure.canOpenNewPosition) break;

      const opened = await this.enterPosition(ranking, portfolioSnapshot.activeCapital, sizingPct, options.mode, now);
      if (opened) openPairs.add(key);
    }
  }

  private async enterPosition(
    ranking: Ranking,
    activeCapital: string,
    sizingPct: number,
    mode: TradingMode,
    now: Date,
  ): Promise<Position | null> {
    const paperMode = mode === 'PAPER';
    const exchange = ranking.exchange as ExchangeName;
    const [snapshot] = await this.marketSnapshotsRepository.listBySymbol(exchange, ranking.symbol, 1);
    if (!snapshot) return null;

    // Use the live order book ask (+slippage) so the BUY is marketable and fills, rather than the
    // possibly-stale snapshot price which can leave the order resting below market unfilled.
    const rawPrice = paperMode
      ? new Decimal(snapshot.ask)
      : await this.getMarketablePrice(exchange, ranking.symbol, 'BUY', snapshot.ask);
    if (rawPrice.lte(0)) return null;

    const allocationUsdt = new Decimal(activeCapital).mul(sizingPct).div(100);
    const idrPerUsdt = await fxRateService.getIdrPerUsdt();
    const allocationInQuote = QUOTE_ASSET[exchange] === 'USDT' ? allocationUsdt : allocationUsdt.mul(idrPerUsdt);
    const rawQuantity = allocationInQuote.div(rawPrice);
    if (rawQuantity.lte(0)) return null;

    // Round to the exchange's tick/step filters; an unrounded quantity is rejected by Binance (LOT_SIZE).
    const market = await this.getMarket(exchange, ranking.symbol);
    const price = market ? new Decimal(roundToTick(rawPrice.toFixed(), market.tickSize)) : rawPrice;
    const quantity = market ? new Decimal(roundDownToStep(rawQuantity.toFixed(), market.stepSize)) : rawQuantity;
    if (quantity.lte(0) || price.lte(0)) return null;
    if (market && new Decimal(market.minNotional).gt(0) && quantity.mul(price).lt(market.minNotional)) {
      logger.warn(
        { exchange, symbol: ranking.symbol, notional: quantity.mul(price).toFixed() },
        'Order notional below minNotional, skipping entry',
      );
      return null;
    }

    const opportunity = await this.opportunitiesRepository.findLatestBySymbol(exchange, ranking.symbol);
    const reasons = opportunity
      ? buildEntryReasons({
          spreadScore: Number(opportunity.spreadScore),
          liquidityScore: Number(opportunity.liquidityScore),
          volatilityScore: Number(opportunity.volatilityScore),
          momentumScore: Number(opportunity.momentumScore),
          depthScore: Number(opportunity.depthScore),
          fillProbability: Number(opportunity.fillProbability),
        })
      : [];

    const metadataJson = {
      opportunityScore: ranking.opportunityScore,
      safetyScore: ranking.safetyScore,
      confidenceScore: ranking.confidenceScore,
      reasons,
    };

    const order = await this.placeEntryOrder(exchange, ranking.symbol, price, quantity, mode, metadataJson);
    if (!order) return null;

    if (!paperMode) {
      // Live order placed but not yet confirmed filled; the OrderTrackingService creates
      // the fill, position, and trade journal entry once the exchange reports it filled.
      return null;
    }

    await this.fillsRepository.create({
      mode,
      exchange,
      orderId: order.id,
      symbol: ranking.symbol,
      side: 'BUY',
      price: price.toFixed(8),
      quantity: quantity.toFixed(8),
      feeAsset: QUOTE_ASSET[exchange],
      executedAt: now,
    });

    const position = await this.positionManager.openPosition({
      mode,
      exchange,
      symbol: ranking.symbol,
      side: 'BUY',
      entryPrice: price.toFixed(8),
      quantity: quantity.toFixed(8),
      status: 'OPEN',
      openedAt: now,
    });

    await this.tradeJournalRepository.create({
      mode,
      positionId: position.id,
      exchange,
      symbol: ranking.symbol,
      opportunityScore: ranking.opportunityScore,
      safetyScore: ranking.safetyScore,
      confidenceScore: ranking.confidenceScore,
      reasonJson: { reasons },
    });

    await this.auditLogsRepository.create({
      eventType: 'POSITION_OPENED',
      entityType: 'position',
      entityId: position.id.toString(),
      message: `Opened ${exchange} ${ranking.symbol} position at ${price.toFixed(8)}`,
      metadataJson,
    });
    await this.telegram.sendMessage(
      `Position Opened: ${exchange} ${ranking.symbol} at ${price.toFixed(8)} (qty ${quantity.toFixed(8)})`,
    );

    return position;
  }

  private async placeEntryOrder(
    exchange: ExchangeName,
    symbol: string,
    price: Decimal,
    quantity: Decimal,
    mode: TradingMode,
    metadataJson: Record<string, unknown>,
  ): Promise<Order | null> {
    if (mode === 'PAPER') {
      return this.ordersRepository.create({
        mode,
        exchange,
        symbol,
        side: 'BUY',
        price: price.toFixed(8),
        quantity: quantity.toFixed(8),
        filledQuantity: quantity.toFixed(8),
        status: 'FILLED',
        metadataJson,
      });
    }

    const clientOrderId = generateClientOrderId();
    const order = await this.ordersRepository.create({
      mode,
      exchange,
      symbol,
      side: 'BUY',
      price: price.toFixed(8),
      quantity: quantity.toFixed(8),
      status: 'PENDING',
      clientOrderId,
      metadataJson,
    });

    try {
      const placed = await this.exchanges[exchange].placeOrder({
        symbol,
        side: 'BUY',
        type: 'LIMIT',
        quantity: quantity.toFixed(8),
        price: price.toFixed(8),
        clientOrderId,
      });
      return (
        (await this.ordersRepository.update(order.id, {
          exchangeOrderId: placed.exchangeOrderId,
          status: 'PLACED',
        })) ?? order
      );
    } catch (err) {
      logger.error({ err, exchange, symbol }, 'Failed to place order');
      await this.ordersRepository.updateStatus(order.id, 'REJECTED');
      return null;
    }
  }
}
