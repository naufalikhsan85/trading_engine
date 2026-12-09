/**
 * Backtest harness — replays real historical klines through the engine and prints performance
 * metrics. Validates the Phase 2 data foundation end-to-end (getKlines → indicators → backtest →
 * metrics). The strategy here is a reference EMA-crossover with an ATR stop; the real dual-momentum
 * strategy arrives in Phase 3.
 *
 * Usage: npx tsx scripts/backtest-cli.ts [BINANCE|INDODAX] [SYMBOL] [INTERVAL] [LIMIT] [ema|dualmom]
 *   e.g. npx tsx scripts/backtest-cli.ts INDODAX sol_idr 4h 500 dualmom
 */
import { BinanceExchange } from '../src/exchange/binance/binanceExchange.js';
import { IndodaxExchange } from '../src/exchange/indodax/indodaxExchange.js';
import { runBacktest, type Strategy } from '../src/backtest/backtest.js';
import { computeMetrics } from '../src/backtest/metrics.js';
import { atr, candles, closes, ema } from '../src/indicator/indicators.js';
import {
  createDualMomentumStrategy,
  DEFAULT_DUAL_MOMENTUM_CONFIG,
  dualMomentumWarmup,
} from '../src/strategy/dualMomentum.js';
import type { Exchange } from '../src/exchange/exchange.interface.js';
import type { ExchangeName } from '../src/shared/enums/exchange.js';
import type { Kline, KlineInterval } from '../src/shared/types/exchange.js';

const FAST = 12;
const SLOW = 26;
const ATR_PERIOD = 14;
const ATR_STOP_MULT = 2;

/** Reference EMA-crossover strategy with an ATR stop. */
function buildEmaCross(klines: Kline[]): { strategy: Strategy; warmup: number } {
  const closeSeq = closes(klines);
  const emaFast = ema(closeSeq, FAST);
  const emaSlow = ema(closeSeq, SLOW);
  const atrSeq = atr(candles(klines), ATR_PERIOD);

  const strategy: Strategy = ({ i, candle, position }) => {
    const fast = emaFast[i];
    const slow = emaSlow[i];
    const prevFast = emaFast[i - 1];
    const prevSlow = emaSlow[i - 1];
    if (fast === null || slow === null || prevFast == null || prevSlow == null) return { type: 'HOLD' };
    const crossedUp = prevFast <= prevSlow && fast > slow;
    const crossedDown = prevFast >= prevSlow && fast < slow;
    if (!position && crossedUp) {
      const a = atrSeq[i];
      const stopLoss = a != null ? Number(candle.close) - ATR_STOP_MULT * a : undefined;
      return { type: 'ENTER', sizeFraction: 0.95, ...(stopLoss !== undefined ? { stopLoss } : {}), reason: 'ema_cross_up' };
    }
    if (position && crossedDown) return { type: 'EXIT', reason: 'ema_cross_down' };
    return { type: 'HOLD' };
  };
  return { strategy, warmup: SLOW };
}

const BTC_SYMBOL: Record<ExchangeName, string> = { BINANCE: 'BTCUSDT', INDODAX: 'btc_idr' };

async function main(): Promise<void> {
  const exchangeName = (process.argv[2] ?? 'BINANCE').toUpperCase() as ExchangeName;
  const symbol = process.argv[3] ?? (exchangeName === 'INDODAX' ? 'btc_idr' : 'BTCUSDT');
  const interval = (process.argv[4] ?? '4h') as KlineInterval;
  const limit = Number(process.argv[5] ?? 500);
  const strategyName = (process.argv[6] ?? 'ema').toLowerCase();

  const exchange: Exchange = exchangeName === 'INDODAX' ? new IndodaxExchange() : new BinanceExchange();
  const klines = await exchange.getKlines(symbol, interval, limit);
  console.log(`Loaded ${klines.length} ${symbol} ${interval} candles from ${exchangeName} (strategy: ${strategyName})`);

  let strategy: Strategy;
  let warmup: number;
  if (strategyName === 'dualmom') {
    const benchmark = await exchange.getKlines(BTC_SYMBOL[exchangeName], interval, limit);
    strategy = createDualMomentumStrategy(klines, benchmark, DEFAULT_DUAL_MOMENTUM_CONFIG);
    warmup = dualMomentumWarmup(DEFAULT_DUAL_MOMENTUM_CONFIG);
  } else {
    ({ strategy, warmup } = buildEmaCross(klines));
  }

  const result = runBacktest(klines, strategy, {
    exchange: exchangeName,
    startingCapital: 10_000,
    slippagePct: 0.0005,
    warmupBars: warmup,
  });
  const m = computeMetrics(result);

  const pct = (n: number): string => `${n.toFixed(2)}%`;
  console.log('\n=== Backtest result ===');
  console.log(`Period            : ${new Date(klines[0]!.openTime).toISOString().slice(0, 10)} → ${new Date(klines.at(-1)!.openTime).toISOString().slice(0, 10)}`);
  console.log(`Starting / Final  : ${result.startingEquity} → ${result.finalEquity}`);
  console.log(`Total return      : ${pct(m.totalReturnPct)}`);
  console.log(`Trades            : ${m.totalTrades} (W ${m.wins} / L ${m.losses})`);
  console.log(`Win rate          : ${pct(m.winRate * 100)}`);
  console.log(`Profit factor     : ${m.profitFactor === null ? 'n/a' : m.profitFactor.toFixed(2)}`);
  console.log(`Expectancy/trade  : ${m.expectancy}`);
  console.log(`Avg win / avg loss: ${m.avgWin} / ${m.avgLoss} (ratio ${m.avgWinLossRatio?.toFixed(2) ?? 'n/a'})`);
  console.log(`Max drawdown      : ${pct(m.maxDrawdownPct)}`);
  console.log(`Sharpe (per-trade): ${m.sharpe?.toFixed(2) ?? 'n/a'}`);
  console.log('\nGate 4 reference (NOT yet, this is a demo strategy): PF>1.5 AND expectancy>0 AND DD<target AND >=100 trades');
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error('Backtest failed:', err);
  process.exit(1);
});
