import { Decimal } from 'decimal.js';
import type { Exchange } from '../exchange/Exchange.js';
import type { Ledger } from '../core/ledger.js';
import type { Ticker24hr } from '../types.js';
import { config } from '../config.js';
import { logger } from '../logger.js';

const BINANCE_QUOTE_ASSET = 'USDT';

/** Monday (UTC) of the ISO week containing `date`, as YYYY-MM-DD. */
function isoWeekKey(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 1 - dayNum);
  return d.toISOString().slice(0, 10);
}

interface PeriodKeys {
  day: string;
  week: string;
  month: string;
}

/**
 * Portfolio-wide risk manager (AOH_IMPLEMENTATION_PLAN.md §4.9). Supersedes the
 * single-symbol RiskManager: aggregates equity across all configured exchanges
 * (converted to `config.equityBaseCurrency`), tracks per-strategy exposure, and
 * enforces per-pair / active-exposure caps plus daily/weekly/monthly stop-losses
 * and a multi-trigger kill switch.
 */
export class TieredRiskManager {
  private peakEquity: Decimal | null = null;
  private periodKeys: PeriodKeys | null = null;
  private periodStartEquity: { day: Decimal; week: Decimal; month: Decimal } = {
    day: new Decimal(0),
    week: new Decimal(0),
    month: new Decimal(0),
  };
  private killSwitch = false;
  private tradingDisabled = false;
  private lastUsdtIdrRate: Decimal | null = null;
  /** key = `${strategyId}:${symbol}` -> current notional exposure (quote currency) */
  private exposures = new Map<string, Decimal>();
  private killSwitchCbs: ((type: string, message: string) => void)[] = [];

  constructor(private exchanges: Map<string, Exchange>, private ledger: Ledger) {}

  onKillSwitch(cb: (type: string, message: string) => void): void {
    this.killSwitchCbs.push(cb);
  }

  isKillSwitchActive(): boolean {
    return this.killSwitch;
  }

  isTradingDisabled(): boolean {
    return this.tradingDisabled || this.killSwitch;
  }

  /**
   * Total portfolio equity denominated in `config.equityBaseCurrency` (default USDT).
   * Binance balances are valued via `<ASSET>USDT` mid price; Indodax balances via
   * `<asset>idr` mid price and then converted USDT using the `usdtidr` mid price.
   * Never throws: on per-exchange failure, that exchange's contribution is skipped
   * (with a warning) so drawdown checks can still run on stale-but-available data.
   */
  async getTotalEquityQuote(): Promise<Decimal> {
    let total = new Decimal(0);

    for (const [name, exchange] of this.exchanges) {
      try {
        const quoteNative = name === 'indodax' ? 'IDR' : BINANCE_QUOTE_ASSET;
        const [balances, tickers] = await Promise.all([exchange.getBalances(), exchange.getTickers24hr()]);

        let subtotal = new Decimal(0);
        for (const b of balances) {
          const amount = b.free.plus(b.locked);
          if (amount.lte(0)) continue;
          if (b.asset.toUpperCase() === quoteNative) {
            subtotal = subtotal.plus(amount);
            continue;
          }
          const symbol = name === 'indodax' ? `${b.asset.toLowerCase()}idr` : `${b.asset.toUpperCase()}USDT`;
          const mid = this.midFromTickers(tickers, symbol);
          if (mid) subtotal = subtotal.plus(amount.times(mid));
        }

        if (name === 'indodax') {
          const rate = this.midFromTickers(tickers, 'usdtidr') ?? this.lastUsdtIdrRate;
          if (rate && rate.gt(0)) {
            this.lastUsdtIdrRate = rate;
            total = total.plus(subtotal.dividedBy(rate));
          } else {
            logger.warn({ component: 'tieredRisk' }, 'usdtidr rate unavailable, skipping indodax equity contribution');
          }
        } else {
          total = total.plus(subtotal);
        }
      } catch (err) {
        logger.warn({ component: 'tieredRisk', exchange: name, err }, 'failed to compute exchange equity');
      }
    }

    return total;
  }

  private midFromTickers(tickers: Ticker24hr[], symbol: string): Decimal | null {
    const t = tickers.find((x) => x.symbol.toLowerCase() === symbol.toLowerCase());
    if (!t) return null;
    return t.bidPrice.plus(t.askPrice).dividedBy(2);
  }

  /** Inventory value (base asset qty * price) for a Binance symbol, in USDT. Used by GridStrategy. */
  async getInventoryQuote(symbol: string, midPrice: Decimal): Promise<Decimal> {
    const exchange = this.exchanges.get('binance');
    if (!exchange) return new Decimal(0);
    const baseAsset = symbol.replace(BINANCE_QUOTE_ASSET, '');
    const balances = await exchange.getBalances();
    const base = balances.find((b) => b.asset === baseAsset);
    if (!base) return new Decimal(0);
    return base.free.plus(base.locked).times(midPrice);
  }

  registerExposure(strategyId: string, symbol: string, notional: Decimal): void {
    this.exposures.set(`${strategyId}:${symbol}`, notional);
  }

  unregisterExposure(strategyId: string, symbol: string): void {
    this.exposures.delete(`${strategyId}:${symbol}`);
  }

  /** Pre-trade check for an order placed by `strategyId` on `symbol`. */
  async canPlaceOrder(strategyId: string, symbol: string, midPrice: Decimal, orderNotional: Decimal): Promise<boolean> {
    if (this.isTradingDisabled()) return false;
    if (orderNotional.lte(0)) return true;
    return this.checkExposureLimits(symbol, orderNotional);
  }

  /** Pre-trade check used by CapitalAllocator before a PositionManager is created (no strategyId yet). */
  async canOpenPosition(symbol: string, notional: Decimal): Promise<boolean> {
    if (this.isTradingDisabled()) return false;
    if (notional.lte(0)) return true;
    return this.checkExposureLimits(symbol, notional);
  }

  private async checkExposureLimits(symbol: string, orderNotional: Decimal): Promise<boolean> {
    const totalEquity = await this.getTotalEquityQuote();
    if (totalEquity.lte(0)) return true;

    let perPairExposure = new Decimal(0);
    let totalActiveExposure = new Decimal(0);
    for (const [key, notional] of this.exposures) {
      totalActiveExposure = totalActiveExposure.plus(notional);
      if (key.endsWith(`:${symbol}`)) perPairExposure = perPairExposure.plus(notional);
    }

    if (perPairExposure.plus(orderNotional).gt(totalEquity.times(config.maxExposurePerPairPct))) {
      logger.warn(
        { component: 'tieredRisk', symbol, perPairExposure: perPairExposure.toString(), totalEquity: totalEquity.toString() },
        'per-pair exposure cap reached, skipping order',
      );
      return false;
    }

    if (totalActiveExposure.plus(orderNotional).gt(totalEquity.times(config.maxActiveExposurePct))) {
      logger.warn(
        { component: 'tieredRisk', symbol, totalActiveExposure: totalActiveExposure.toString(), totalEquity: totalEquity.toString() },
        'active exposure cap reached, skipping order',
      );
      return false;
    }

    return true;
  }

  private drawdown(start: Decimal, current: Decimal): Decimal {
    if (start.lte(0)) return new Decimal(0);
    return start.minus(current).dividedBy(start);
  }

  /** Overall portfolio drawdown from peak equity vs DRAWDOWN_STOP_PCT (kill switch). */
  async checkDrawdown(): Promise<void> {
    const equity = await this.getTotalEquityQuote();
    if (equity.lte(0)) return;

    if (this.peakEquity === null || equity.gt(this.peakEquity)) {
      this.peakEquity = equity;
      return;
    }

    const drawdown = this.drawdown(this.peakEquity, equity);
    if (drawdown.gt(config.drawdownStopPct)) {
      await this.triggerKillSwitch('drawdown_stop', `portfolio drawdown ${drawdown.toFixed(4)} exceeds ${config.drawdownStopPct}`);
    }
  }

  /** Resets day/week/month equity baselines on period rollover and enforces period stop-losses. */
  async checkPeriodStopLoss(now: Date): Promise<void> {
    const equity = await this.getTotalEquityQuote();
    if (equity.lte(0)) return;

    const dayKey = now.toISOString().slice(0, 10);
    const monthKey = now.toISOString().slice(0, 7);
    const weekKey = isoWeekKey(now);

    if (this.periodKeys === null) {
      this.periodKeys = { day: dayKey, week: weekKey, month: monthKey };
      this.periodStartEquity = { day: equity, week: equity, month: equity };
      await this.ledger.upsertDailyPnl({ date: dayKey, startEquity: equity });
      await this.ledger.upsertMonthlyPnl({ month: monthKey, startEquity: equity });
    } else {
      if (this.periodKeys.day !== dayKey) {
        this.periodKeys.day = dayKey;
        this.periodStartEquity.day = equity;
        this.tradingDisabled = false;
        await this.ledger.upsertDailyPnl({ date: dayKey, startEquity: equity });
      }
      if (this.periodKeys.week !== weekKey) {
        this.periodKeys.week = weekKey;
        this.periodStartEquity.week = equity;
      }
      if (this.periodKeys.month !== monthKey) {
        this.periodKeys.month = monthKey;
        this.periodStartEquity.month = equity;
        await this.ledger.upsertMonthlyPnl({ month: monthKey, startEquity: equity });
      }
    }

    const dayDD = this.drawdown(this.periodStartEquity.day, equity);
    const weekDD = this.drawdown(this.periodStartEquity.week, equity);
    const monthDD = this.drawdown(this.periodStartEquity.month, equity);

    if (dayDD.gt(config.dailyStoplossPct) && !this.tradingDisabled) {
      this.tradingDisabled = true;
      const message = `daily drawdown ${dayDD.toFixed(4)} exceeds ${config.dailyStoplossPct}`;
      logger.error({ component: 'tieredRisk' }, message);
      await this.ledger.recordSystemEvent('daily_stoploss', 'warning', message);
    }

    if (weekDD.gt(config.weeklyStoplossPct) && !this.tradingDisabled) {
      this.tradingDisabled = true;
      const message = `weekly drawdown ${weekDD.toFixed(4)} exceeds ${config.weeklyStoplossPct}`;
      logger.error({ component: 'tieredRisk' }, message);
      await this.ledger.recordSystemEvent('weekly_stoploss', 'warning', message);
    }

    if (monthDD.gt(config.monthlyStoplossPct)) {
      await this.triggerKillSwitch('monthly_stoploss', `monthly drawdown ${monthDD.toFixed(4)} exceeds ${config.monthlyStoplossPct}`);
    }

    await this.ledger.upsertDailyPnl({
      date: dayKey,
      startEquity: this.periodStartEquity.day,
      endEquity: equity,
      realizedPnl: equity.minus(this.periodStartEquity.day),
      maxDrawdownPct: dayDD,
    });
    await this.ledger.upsertMonthlyPnl({
      month: monthKey,
      startEquity: this.periodStartEquity.month,
      endEquity: equity,
      realizedPnl: equity.minus(this.periodStartEquity.month),
      maxDrawdownPct: monthDD,
    });
  }

  /** Exchange WS/polling unavailable -> kill switch trigger. */
  onWsStatus(connected: boolean): void {
    if (connected) return;
    this.triggerKillSwitch('exchange_unavailable', 'exchange market/user data stream disconnected').catch((err) =>
      logger.error({ component: 'tieredRisk', err }, 'failed to trigger kill switch'),
    );
  }

  /** Called from the reconciliation loop when local vs exchange state diverges. */
  reportBalanceMismatch(): void {
    this.triggerKillSwitch('balance_mismatch', 'reconciliation detected a balance mismatch').catch((err) =>
      logger.error({ component: 'tieredRisk', err }, 'failed to trigger kill switch'),
    );
  }

  /** Called from Ledger's error handler on persistent DB failures. */
  reportDbFailure(): void {
    this.triggerKillSwitch('db_failure', 'ledger reported a persistent database failure').catch((err) =>
      logger.error({ component: 'tieredRisk', err }, 'failed to trigger kill switch'),
    );
  }

  reportReconciliationFailure(): void {
    this.triggerKillSwitch('reconciliation_failure', 'reconciliation loop failed').catch((err) =>
      logger.error({ component: 'tieredRisk', err }, 'failed to trigger kill switch'),
    );
  }

  private async triggerKillSwitch(type: string, message: string): Promise<void> {
    if (this.killSwitch) return;
    this.killSwitch = true;
    this.tradingDisabled = true;
    logger.error({ component: 'tieredRisk', type, message }, 'KILL SWITCH triggered');
    try {
      await this.ledger.recordSystemEvent(type, 'critical', message);
    } catch (err) {
      logger.error({ component: 'tieredRisk', err }, 'failed to record kill switch system event');
    }
    for (const cb of this.killSwitchCbs) cb(type, message);
  }
}
