import type { Exchange } from '../exchange/exchange.interface.js';
import type { PositionsRepository } from '../db/repositories/positionsRepository.js';
import type { SettingsRepository } from '../db/repositories/settingsRepository.js';
import type { Position } from '../db/schema/index.js';
import type { ExchangeName } from '../shared/enums/exchange.js';
import { modeFromPaperFlag, type TradingMode } from '../shared/enums/tradingMode.js';
import type { KlineInterval } from '../shared/types/exchange.js';
import { logger } from '../shared/utils/logger.js';
import {
  decidePortfolioTarget,
  type StrategySignalConfig,
  type SymbolEligibility,
} from '../strategy/portfolioStrategy.js';
import type { Regime } from '../strategy/regime.js';

/** Per-exchange trading universe and its momentum benchmark (BTC). */
export interface ExchangeUniverse {
  symbols: string[];
  benchmark: string;
}

export interface V2StrategyConfig extends StrategySignalConfig {
  interval: KlineInterval;
  klineLimit: number;
  /** Fraction of equity deployed across the K slots when fully invested. */
  targetExposure: number;
  universes: Record<ExchangeName, ExchangeUniverse>;
}

/** The daily rebalance decision for one exchange: what to close, keep, and open. */
export interface RebalancePlan {
  exchange: ExchangeName;
  mode: TradingMode;
  tradeable: boolean;
  regime: Regime | null;
  exits: Position[]; // open positions to close (rotated out, or all-cash in bear)
  holds: Position[]; // open positions still in the target top-K
  entries: SymbolEligibility[]; // new positions to open (with ATR stop levels)
}

/**
 * AOH Strategy V2 live executor (cross-sectional top-K momentum rotation). Runs once per day: pulls
 * the latest daily klines, decides the target portfolio via the SHARED decision logic (identical to
 * the validated backtest), and computes a rebalance plan against the current open positions. Order
 * execution is layered on top of this plan; `computeRebalancePlan` is side-effect free so it can be
 * dry-run safely before any real orders are placed.
 */
export class V2StrategyService {
  private readonly exchanges: Record<ExchangeName, Exchange>;

  constructor(
    exchanges: Exchange[],
    private readonly positionsRepository: PositionsRepository,
    private readonly settingsRepository: SettingsRepository,
    private readonly config: V2StrategyConfig,
  ) {
    this.exchanges = Object.fromEntries(exchanges.map((e) => [e.name, e])) as Record<ExchangeName, Exchange>;
  }

  async currentMode(): Promise<TradingMode> {
    const settings = await this.settingsRepository.findLatest();
    return modeFromPaperFlag(settings?.paperMode ?? true);
  }

  /** Computes (without side effects) the day's rebalance plan for one exchange. */
  async computeRebalancePlan(exchangeName: ExchangeName, mode: TradingMode): Promise<RebalancePlan> {
    const exchange = this.exchanges[exchangeName];
    const universe = this.config.universes[exchangeName];

    const benchmark = await exchange.getKlines(universe.benchmark, this.config.interval, this.config.klineLimit);
    const symbolData = await Promise.all(
      universe.symbols.map(async (symbol) => ({
        symbol,
        klines: await exchange.getKlines(symbol, this.config.interval, this.config.klineLimit),
      })),
    );

    const target = decidePortfolioTarget(symbolData, benchmark, this.config);
    const targetSet = new Set(target.topK);

    const openHere = (await this.positionsRepository.listOpen(mode)).filter((p) => p.exchange === exchangeName);
    const heldSymbols = new Set(openHere.map((p) => p.symbol));

    if (!target.tradeable) {
      // Bear / below macro guard: rotate fully to cash.
      return { exchange: exchangeName, mode, tradeable: false, regime: target.regime, exits: openHere, holds: [], entries: [] };
    }

    const exits = openHere.filter((p) => !targetSet.has(p.symbol));
    const holds = openHere.filter((p) => targetSet.has(p.symbol));
    const openSlots = Math.max(0, this.config.topK - holds.length);
    const entries = target.ranked
      .filter((e) => targetSet.has(e.symbol) && !heldSymbols.has(e.symbol))
      .slice(0, openSlots);

    return { exchange: exchangeName, mode, tradeable: true, regime: target.regime, exits, holds, entries };
  }

  /** Logs a human-readable summary of the plan (used for dry-runs and audit). */
  logPlan(plan: RebalancePlan): void {
    logger.info(
      {
        exchange: plan.exchange,
        mode: plan.mode,
        regime: plan.regime,
        tradeable: plan.tradeable,
        exits: plan.exits.map((p) => p.symbol),
        holds: plan.holds.map((p) => p.symbol),
        entries: plan.entries.map((e) => ({ symbol: e.symbol, rs: Number(e.rs.toFixed(4)), stop: e.stopLevel })),
      },
      'V2 daily rebalance plan',
    );
  }
}
