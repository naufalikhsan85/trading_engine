import { Decimal } from 'decimal.js';
import type { BotStateRepository } from '../db/repositories/botStateRepository.js';
import type { DailyPnlRepository } from '../db/repositories/dailyPnlRepository.js';
import type { MonthlyPnlRepository } from '../db/repositories/monthlyPnlRepository.js';
import type { PortfolioSnapshotsRepository } from '../db/repositories/portfolioSnapshotsRepository.js';
import type { PositionsRepository } from '../db/repositories/positionsRepository.js';
import type { SettingsRepository } from '../db/repositories/settingsRepository.js';
import type { SystemEventsRepository } from '../db/repositories/systemEventsRepository.js';
import type { CurrencyConverter } from '../portfolio/conversion.js';
import { QUOTE_ASSET } from '../portfolio/constants.js';
import type { TelegramService } from '../notifications/telegram.service.js';
import type { SystemEventLevel } from '../shared/enums/systemEventLevel.js';
import { modeFromPaperFlag } from '../shared/enums/tradingMode.js';
import { logger } from '../shared/utils/logger.js';
import {
  computeReturnPct,
  exceedsActiveExposure,
  exceedsMaxOpenPositions,
  exceedsPairExposure,
  hasConsecutiveLosses,
  isStopLossBreached,
} from './scoring.js';

const DEFAULT_MAX_PAIR_EXPOSURE_PCT = 20;
const DEFAULT_MAX_ACTIVE_EXPOSURE_PCT = 50;
const DEFAULT_MAX_OPEN_POSITIONS = 3;
const CONSECUTIVE_LOSS_THRESHOLD = 5;

export interface ExposureCheck {
  equity: number;
  activeExposurePct: number;
  pairExposurePct: Record<string, number>;
  openPositions: number;
  maxOpenPositions: number;
  canOpenNewPosition: boolean;
  violations: string[];
}

function startOfUtcDay(date: Date, offsetDays = 0): Date {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + offsetDays);
  result.setUTCHours(0, 0, 0, 0);
  return result;
}

function startOfUtcMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

/** T047-T051: exposure limits, daily/weekly/monthly stop losses, and the circuit breaker. */
export class RiskEngineService {
  constructor(
    private readonly portfolioSnapshotsRepository: PortfolioSnapshotsRepository,
    private readonly positionsRepository: PositionsRepository,
    private readonly dailyPnlRepository: DailyPnlRepository,
    private readonly monthlyPnlRepository: MonthlyPnlRepository,
    private readonly botStateRepository: BotStateRepository,
    private readonly systemEventsRepository: SystemEventsRepository,
    private readonly settingsRepository: SettingsRepository,
    private readonly converter: CurrencyConverter,
    private readonly telegram: TelegramService,
  ) {}

  /** T048-T050: refresh daily/monthly PnL records and trigger stop losses / circuit breaker as needed. */
  async evaluate(now: Date): Promise<void> {
    const settings = await this.settingsRepository.findLatest();
    if (!settings) return;

    const mode = modeFromPaperFlag(settings.paperMode);
    const latestSnapshot = await this.portfolioSnapshotsRepository.findLatest(mode);
    if (!latestSnapshot) return;

    const equity = new Decimal(latestSnapshot.totalEquity);
    const realizedPnl = new Decimal(latestSnapshot.realizedPnl);
    const unrealizedPnl = new Decimal(latestSnapshot.unrealizedPnl);

    const yesterdayRow = await this.dailyPnlRepository.findByDate(startOfUtcDay(now, -1), mode);
    const previousEquity = yesterdayRow ? new Decimal(yesterdayRow.equity) : equity;
    const dailyReturnPct = computeReturnPct(equity.toNumber(), previousEquity.toNumber());

    await this.dailyPnlRepository.upsertForDate(now, mode, {
      realizedPnl: realizedPnl.toFixed(8),
      unrealizedPnl: unrealizedPnl.toFixed(8),
      equity: equity.toFixed(8),
      returnPct: dailyReturnPct.toFixed(4),
    });

    const weekAgoRow = await this.dailyPnlRepository.findByDate(startOfUtcDay(now, -7), mode);
    const weekAgoEquity = weekAgoRow ? new Decimal(weekAgoRow.equity) : equity;
    const weeklyReturnPct = computeReturnPct(equity.toNumber(), weekAgoEquity.toNumber());

    const monthStart = startOfUtcMonth(now);
    const monthStartRow = await this.dailyPnlRepository.findByDate(monthStart, mode);
    const monthStartEquity = monthStartRow ? new Decimal(monthStartRow.equity) : equity;
    const monthlyReturnPct = computeReturnPct(equity.toNumber(), monthStartEquity.toNumber());

    const monthRows = await this.dailyPnlRepository.listSince(monthStart, mode);
    const peakEquity = monthRows.reduce((max, row) => Decimal.max(max, new Decimal(row.equity)), equity);
    const drawdownPct = computeReturnPct(equity.toNumber(), peakEquity.toNumber());

    await this.monthlyPnlRepository.upsertForMonth(now.getUTCFullYear(), now.getUTCMonth() + 1, mode, {
      realizedPnl: realizedPnl.toFixed(8),
      returnPct: monthlyReturnPct.toFixed(4),
      drawdownPct: drawdownPct.toFixed(4),
    });

    if (isStopLossBreached(monthlyReturnPct, Number(settings.monthlyStopLoss))) {
      await this.triggerCircuitBreaker(`Monthly stop loss breached (${monthlyReturnPct.toFixed(2)}%)`, 'CRITICAL', {
        killSwitch: true,
      });
      return;
    }

    if (isStopLossBreached(weeklyReturnPct, Number(settings.weeklyStopLoss))) {
      await this.triggerCircuitBreaker(`Weekly stop loss breached (${weeklyReturnPct.toFixed(2)}%)`, 'ERROR');
    }

    if (isStopLossBreached(dailyReturnPct, Number(settings.dailyStopLoss))) {
      await this.triggerCircuitBreaker(`Daily stop loss breached (${dailyReturnPct.toFixed(2)}%)`, 'ERROR');
    }

    const closedPositions = await this.positionsRepository.listClosed(mode);
    const recentResults = closedPositions.slice(0, CONSECUTIVE_LOSS_THRESHOLD).map((p) => Number(p.realizedPnl));
    if (hasConsecutiveLosses(recentResults, CONSECUTIVE_LOSS_THRESHOLD)) {
      await this.triggerCircuitBreaker(
        `${CONSECUTIVE_LOSS_THRESHOLD} consecutive losing trades detected`,
        'WARNING',
      );
    }
  }

  /** T047: exposure limits consulted by the execution engine before opening a new position. */
  async checkExposure(): Promise<ExposureCheck> {
    const settings = await this.settingsRepository.findLatest();
    const mode = modeFromPaperFlag(settings?.paperMode ?? true);
    const latestSnapshot = await this.portfolioSnapshotsRepository.findLatest(mode);
    const equity = latestSnapshot ? new Decimal(latestSnapshot.totalEquity) : new Decimal(0);
    const equityNum = equity.toNumber();

    const maxPairExposurePct = settings ? Number(settings.maxPairExposure) : DEFAULT_MAX_PAIR_EXPOSURE_PCT;
    const maxActiveExposurePct = settings ? Number(settings.maxActiveExposure) : DEFAULT_MAX_ACTIVE_EXPOSURE_PCT;
    const maxOpenPositions = settings ? settings.maxOpenPositions : DEFAULT_MAX_OPEN_POSITIONS;

    const openPositions = await this.positionsRepository.listOpen(mode);
    const pairExposure = new Map<string, Decimal>();
    let activeExposure = new Decimal(0);

    for (const position of openPositions) {
      const notionalInQuote = new Decimal(position.entryPrice).mul(position.quantity);
      const notionalUsdt = await this.converter.toUsdt(
        position.exchange,
        QUOTE_ASSET[position.exchange],
        notionalInQuote.toFixed(8),
      );
      const key = `${position.exchange}:${position.symbol}`;
      pairExposure.set(key, (pairExposure.get(key) ?? new Decimal(0)).add(notionalUsdt));
      activeExposure = activeExposure.add(notionalUsdt);
    }

    const violations: string[] = [];
    const pairExposurePct: Record<string, number> = {};
    for (const [key, value] of pairExposure) {
      const pct = equityNum > 0 ? value.div(equityNum).mul(100).toNumber() : 0;
      pairExposurePct[key] = pct;
      if (exceedsPairExposure(pct, maxPairExposurePct)) {
        violations.push(`Pair exposure for ${key} is ${pct.toFixed(2)}% (max ${maxPairExposurePct}%)`);
      }
    }

    const activeExposurePct = equityNum > 0 ? activeExposure.div(equityNum).mul(100).toNumber() : 0;
    if (exceedsActiveExposure(activeExposurePct, maxActiveExposurePct)) {
      violations.push(`Active exposure is ${activeExposurePct.toFixed(2)}% (max ${maxActiveExposurePct}%)`);
    }

    if (exceedsMaxOpenPositions(openPositions.length, maxOpenPositions)) {
      violations.push(`Open positions ${openPositions.length} reached the maximum of ${maxOpenPositions}`);
    }

    return {
      equity: equityNum,
      activeExposurePct,
      pairExposurePct,
      openPositions: openPositions.length,
      maxOpenPositions,
      canOpenNewPosition: violations.length === 0,
      violations,
    };
  }

  /** T051: pause trading (and optionally trip the kill switch), recording a system event. */
  async triggerCircuitBreaker(
    reason: string,
    level: SystemEventLevel,
    opts: { killSwitch?: boolean } = {},
  ): Promise<void> {
    const state = await this.botStateRepository.get();
    const alreadyHandled = state.isPaused && (state.killSwitchTriggered || !opts.killSwitch);

    await this.systemEventsRepository.create({ level, source: 'risk-engine', message: reason });
    logger.warn({ reason, level, killSwitch: opts.killSwitch ?? false }, 'Circuit breaker triggered');
    await this.telegram.sendMessage(`Circuit Breaker Triggered: ${reason}`);

    if (alreadyHandled) return;

    await this.botStateRepository.update({
      isPaused: true,
      pauseReason: reason,
      killSwitchTriggered: opts.killSwitch ?? state.killSwitchTriggered,
    });
  }
}
