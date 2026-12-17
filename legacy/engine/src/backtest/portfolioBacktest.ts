import { Decimal } from 'decimal.js';
import type { Kline } from '../shared/types/exchange.js';
import type { ExchangeName } from '../shared/enums/exchange.js';
import { FEE_RATE_BUY, FEE_RATE_SELL } from '../execution/constants.js';
import { closes, sma } from '../indicator/indicators.js';
import { regimeSeries, type RegimeConfig, DEFAULT_REGIME_CONFIG } from '../strategy/regime.js';
import { buildSignals, evalEligibility, isTradeable, macroOkAt, type SymbolSignals } from '../strategy/portfolioStrategy.js';
import type { BacktestResult, BacktestTrade, EquityPoint } from './backtest.js';

export interface PortfolioConfig {
  startingCapital: number;
  exchange: ExchangeName;
  /** Hold the K strongest eligible symbols. */
  topK: number;
  /** Fraction of equity deployed when fully invested across K slots (0..1). Each slot ≈ equity*exp/K. */
  targetExposure: number;
  momentumLookback: number;
  emaTrendPeriod: number;
  atrPeriod: number;
  atrMultStop: number;
  /** Macro guard: only deploy while BTC close > this SMA; 0 disables. */
  macroTrendSmaPeriod: number;
  minRelativeStrength: number;
  /** Require volume above its SMA (expansion) to be eligible. */
  volumeConfirm: boolean;
  volumeSmaPeriod: number;
  /** Require close above the prior-N-bar high (Donchian breakout) to be eligible. */
  breakoutConfirm: boolean;
  breakoutLookback: number;
  slippagePct: number;
  /** Allow holding through SIDEWAYS regime (else BULL-only). */
  allowSideways: boolean;
  /** Portfolio drawdown circuit breaker: liquidate all if equity falls this fraction from its peak,
   *  then pause new entries for `drawdownCooldownBars`. 0 disables. Caps the worst drawdown. */
  maxPortfolioDrawdownPct: number;
  drawdownCooldownBars: number;
  regimeConfig?: RegimeConfig;
}

export const DEFAULT_PORTFOLIO_CONFIG: PortfolioConfig = {
  startingCapital: 10_000,
  exchange: 'INDODAX',
  topK: 3,
  targetExposure: 0.95,
  momentumLookback: 12,
  emaTrendPeriod: 50,
  atrPeriod: 14,
  atrMultStop: 2,
  macroTrendSmaPeriod: 100,
  minRelativeStrength: 0,
  volumeConfirm: false,
  volumeSmaPeriod: 20,
  breakoutConfirm: false,
  breakoutLookback: 20,
  slippagePct: 0.001,
  allowSideways: false,
  maxPortfolioDrawdownPct: 0,
  drawdownCooldownBars: 10,
  regimeConfig: DEFAULT_REGIME_CONFIG,
};

interface OpenPos {
  symbol: string;
  entryTime: number;
  entryPrice: Decimal;
  qty: Decimal;
  stop: Decimal;
}

/**
 * Cross-sectional top-K rotation portfolio backtest (AOH Strategy V2). One shared-capital account
 * trades the whole universe: each bar it ranks eligible symbols by relative strength vs the benchmark
 * and holds the top K, deploying capital efficiently (the fix for V1's idle-capital problem). Exits
 * on ATR stop, regime/macro turning off (all-cash), or dropping out of the top-K (rotation). No fixed
 * take-profit — winners run until they lose rank or hit the stop. Decisions use each bar's close
 * (no lookahead); stops are checked intrabar on subsequent bars. Returns the same shape as the
 * single-symbol backtest so computeMetrics works on it.
 */
export function runPortfolioBacktest(
  universe: { symbol: string; klines: Kline[] }[],
  benchmark: Kline[],
  config: PortfolioConfig = DEFAULT_PORTFOLIO_CONFIG,
): BacktestResult {
  const cfg = config;
  const feeBuy = new Decimal(FEE_RATE_BUY[cfg.exchange] ?? 0);
  const feeSell = new Decimal(FEE_RATE_SELL[cfg.exchange] ?? 0);
  const slip = new Decimal(cfg.slippagePct);
  const regimeCfg = cfg.regimeConfig ?? DEFAULT_REGIME_CONFIG;

  const signals = universe.map((u) => buildSignals(u.symbol, u.klines, benchmark, cfg));
  const signalBySymbol = new Map(signals.map((s) => [s.symbol, s]));
  const regime = regimeSeries(benchmark, regimeCfg);
  const benchClose = closes(benchmark);
  const benchMacroSma = cfg.macroTrendSmaPeriod > 0 ? sma(benchClose, cfg.macroTrendSmaPeriod) : null;

  let cash = new Decimal(cfg.startingCapital);
  const positions = new Map<string, OpenPos>();
  const trades: BacktestTrade[] = [];
  const equityCurve: EquityPoint[] = [];
  let peakEquity = new Decimal(cfg.startingCapital);
  let cooldownUntilBar = -1;

  const priceAt = (s: SymbolSignals, t: number, field: 'close' | 'high' | 'low'): Decimal | null => {
    const idx = s.timeToIdx.get(t);
    return idx === undefined ? null : new Decimal(s.klines[idx]![field]);
  };

  const closePosition = (pos: OpenPos, exitPrice: Decimal, exitTime: number, reason: string, barIdxOfEntry: number): void => {
    const entryNotional = pos.entryPrice.mul(pos.qty);
    const exitNotional = exitPrice.mul(pos.qty);
    const fees = entryNotional.mul(feeBuy).add(exitNotional.mul(feeSell));
    const netPnl = exitNotional.sub(entryNotional).sub(fees);
    cash = cash.add(exitNotional).sub(exitNotional.mul(feeSell));
    trades.push({
      entryTime: pos.entryTime,
      exitTime,
      entryPrice: pos.entryPrice.toFixed(8),
      exitPrice: exitPrice.toFixed(8),
      quantity: pos.qty.toFixed(8),
      grossPnl: exitNotional.sub(entryNotional).toFixed(8),
      fees: fees.toFixed(8),
      netPnl: netPnl.toFixed(8),
      returnPct: entryNotional.gt(0) ? netPnl.div(entryNotional).mul(100).toNumber() : 0,
      barsHeld: barIdxOfEntry,
      entryReason: 'topk_rotation',
      exitReason: reason,
    });
    positions.delete(pos.symbol);
  };

  for (let bi = 0; bi < benchmark.length; bi++) {
    const t = benchmark[bi]!.openTime;

    // 1) Intrabar ATR stops for held positions (entered on a prior bar).
    for (const pos of [...positions.values()]) {
      const low = priceAt(signalBySymbol.get(pos.symbol)!, t, 'low');
      if (low && low.lte(pos.stop)) {
        closePosition(pos, pos.stop.mul(new Decimal(1).sub(slip)), t, 'stop_loss', bi);
      }
    }

    // 2) Regime / macro gate (shared logic with the live executor).
    const reg = regime[bi] ?? null;
    const inCooldown = bi < cooldownUntilBar;
    const tradeable = !inCooldown && isTradeable(reg, macroOkAt(benchClose, benchMacroSma, bi), cfg.allowSideways);

    if (!tradeable) {
      // Go all-cash.
      for (const pos of [...positions.values()]) {
        const c = priceAt(signalBySymbol.get(pos.symbol)!, t, 'close');
        if (c) closePosition(pos, c.mul(new Decimal(1).sub(slip)), t, 'regime_off', bi);
      }
    } else {
      // 3) Rank eligible symbols by relative strength (shared evalEligibility — same as live).
      const eligible = [];
      for (const s of signals) {
        const idx = s.timeToIdx.get(t);
        if (idx === undefined) continue;
        const e = evalEligibility(s, idx, cfg);
        if (e) eligible.push(e);
      }
      eligible.sort((x, y) => y.rs - x.rs);
      const target = new Set(eligible.slice(0, cfg.topK).map((e) => e.symbol));

      // 4a) Exit held positions that dropped out of the target top-K.
      for (const pos of [...positions.values()]) {
        if (!target.has(pos.symbol)) {
          const c = priceAt(signalBySymbol.get(pos.symbol)!, t, 'close');
          if (c) closePosition(pos, c.mul(new Decimal(1).sub(slip)), t, 'dropped_rank', bi);
        }
      }

      // 4b) Enter target symbols not yet held, filling open slots with equal-weight sizing.
      for (const e of eligible) {
        if (positions.size >= cfg.topK) break;
        if (!target.has(e.symbol) || positions.has(e.symbol)) continue;
        const equity = cash.add(
          [...positions.values()].reduce((sum, p) => {
            const c = priceAt(signalBySymbol.get(p.symbol)!, t, 'close');
            return c ? sum.add(c.mul(p.qty)) : sum;
          }, new Decimal(0)),
        );
        const slotValue = equity.mul(cfg.targetExposure).div(cfg.topK);
        const affordable = Decimal.min(slotValue, cash.div(new Decimal(1).add(feeBuy)));
        if (affordable.lte(0)) continue;
        const price = new Decimal(e.close).mul(new Decimal(1).add(slip));
        const qty = affordable.div(price);
        if (qty.lte(0)) continue;
        cash = cash.sub(price.mul(qty)).sub(price.mul(qty).mul(feeBuy));
        positions.set(e.symbol, {
          symbol: e.symbol,
          entryTime: t,
          entryPrice: price,
          qty,
          stop: new Decimal(e.stopLevel),
        });
      }
    }

    // 5) Mark portfolio equity.
    let marketValue = [...positions.values()].reduce((sum, p) => {
      const c = priceAt(signalBySymbol.get(p.symbol)!, t, 'close');
      return c ? sum.add(c.mul(p.qty)) : sum;
    }, new Decimal(0));
    let equity = cash.add(marketValue);

    // 5b) Portfolio drawdown circuit breaker: liquidate and cool down if equity fell too far from peak.
    if (cfg.maxPortfolioDrawdownPct > 0 && peakEquity.gt(0)) {
      const dd = peakEquity.sub(equity).div(peakEquity);
      if (dd.gt(cfg.maxPortfolioDrawdownPct) && positions.size > 0) {
        for (const pos of [...positions.values()]) {
          const c = priceAt(signalBySymbol.get(pos.symbol)!, t, 'close');
          if (c) closePosition(pos, c.mul(new Decimal(1).sub(slip)), t, 'portfolio_drawdown', bi);
        }
        marketValue = new Decimal(0);
        equity = cash;
        peakEquity = equity; // reset the drawdown reference after de-risking
        cooldownUntilBar = bi + cfg.drawdownCooldownBars;
      }
    }
    if (equity.gt(peakEquity)) peakEquity = equity;
    equityCurve.push({ time: t, equity: equity.toFixed(8) });
  }

  // Close any leftover positions at the last bar's close.
  const lastT = benchmark[benchmark.length - 1]?.openTime;
  if (lastT !== undefined) {
    for (const pos of [...positions.values()]) {
      const c = priceAt(signalBySymbol.get(pos.symbol)!, lastT, 'close');
      if (c) closePosition(pos, c.mul(new Decimal(1).sub(slip)), lastT, 'end_of_data', benchmark.length - 1);
    }
    if (equityCurve.length > 0) equityCurve[equityCurve.length - 1]!.equity = cash.toFixed(8);
  }

  const finalEquity = equityCurve.length > 0 ? equityCurve[equityCurve.length - 1]!.equity : cfg.startingCapital.toString();
  return {
    trades,
    equityCurve,
    startingEquity: new Decimal(cfg.startingCapital).toFixed(8),
    finalEquity: new Decimal(finalEquity).toFixed(8),
  };
}
