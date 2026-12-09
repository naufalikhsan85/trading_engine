import { Decimal } from 'decimal.js';
import { config } from './config.js';
import { logger } from './logger.js';
import { BinanceExchange } from './exchange/BinanceExchange.js';
import { IndodaxExchange } from './exchange/IndodaxExchange.js';
import { MarketScanner } from './exchange/marketScanner.js';
import type { Exchange } from './exchange/Exchange.js';
import { Ledger } from './core/ledger.js';
import { OrderManager } from './core/orderManager.js';
import { TieredRiskManager } from './strategy/tieredRiskManager.js';
import { GridEngine } from './strategy/gridEngine.js';
import { ExecutionEngine } from './strategy/executionEngine.js';
import { PositionManagerPool } from './strategy/positionManager.js';
import { CapitalAllocator } from './strategy/capitalAllocator.js';
import { OpportunityScanner } from './strategy/opportunityScanner.js';
import { OpportunityEngine } from './strategy/opportunityEngine.js';
import { SafetyEngine } from './strategy/safetyEngine.js';
import { RankingEngine, opportunityKey } from './strategy/rankingEngine.js';
import type { MarketSnapshot, SafetyScore } from './types.js';
import { startMetricsServer, metrics } from './metrics.js';
import { sendTelegramAlert } from './telegram.js';

const SNAPSHOT_INTERVAL_MS = 5000;

async function main() {
  logger.info(
    { useTestnet: config.useTestnet, dryRun: config.dryRun, symbols: config.symbols, exchanges: config.exchanges },
    'starting binance-mm-bot',
  );

  const ledger = Ledger.create();
  await ledger.init();

  const exchange = new BinanceExchange();
  const orderManager = new OrderManager(exchange, ledger);
  const scanner = new MarketScanner(exchange, ledger);

  // --- AOH: multi-exchange registry (used by TieredRiskManager and opportunity scanning) ---
  const aohExchanges = new Map<string, Exchange>();
  if (config.exchanges.includes('binance')) aohExchanges.set('binance', exchange);
  if (config.exchanges.includes('indodax')) aohExchanges.set('indodax', new IndodaxExchange());

  const riskManager = new TieredRiskManager(aohExchanges, ledger);

  const grids = new Map<string, GridEngine>();
  for (const symbol of config.symbols) {
    grids.set(symbol, new GridEngine(exchange, orderManager, riskManager, ledger, symbol, 'binance'));
  }

  // --- AOH: per-exchange OrderManager / ExecutionEngine, used by PositionManagerPool ---
  const orderManagers = new Map<string, OrderManager>();
  orderManagers.set('binance', orderManager);
  const indodaxExchange = aohExchanges.get('indodax');
  if (indodaxExchange) {
    orderManagers.set('indodax', new OrderManager(indodaxExchange, ledger, config.indodaxDryRun));
  }

  const executionEngines = new Map<string, ExecutionEngine>();
  for (const [name, ex] of aohExchanges) {
    const om = orderManagers.get(name);
    if (om) executionEngines.set(name, new ExecutionEngine(ex, om));
  }

  const positionPool = new PositionManagerPool(orderManagers, executionEngines, ledger, riskManager);
  const capitalAllocator = new CapitalAllocator(riskManager, positionPool);

  // Dispatch fills from every exchange's OrderManager to the position pool.
  // GridEngine registers its own onFill callback in its constructor; both
  // callbacks coexist on the same OrderManager via its fillCbs array.
  for (const [name, om] of orderManagers) {
    om.onFill((event, order) => {
      positionPool.dispatchFill(event, order).catch((err) => {
        metrics.errorsTotal++;
        logger.error({ component: 'main', exchange: name, err }, 'dispatchFill failed');
      });
    });
  }

  riskManager.onKillSwitch((type, message) => {
    logger.error({ component: 'main', type, message }, 'kill switch triggered, shutting down strategies');

    for (const grid of grids.values()) {
      grid.shutdown().catch((err) => logger.error({ component: 'main', err }, 'grid shutdown failed'));
    }

    for (const pm of positionPool.getAll()) {
      if (pm.position.status === 'FILLED') {
        positionPool
          .requestExit(pm.exchange, pm.symbol, 'kill_switch')
          .catch((err) => logger.error({ component: 'main', err }, 'kill switch requestExit failed'));
      } else {
        pm.shutdown().catch((err) => logger.error({ component: 'main', err }, 'position shutdown failed'));
      }
    }

    sendTelegramAlert(`KILL SWITCH triggered: ${type} - ${message}`).catch(() => {});
  });

  exchange.onWsStatus((connected) => {
    metrics.wsConnected = connected ? 1 : 0;
    riskManager.onWsStatus(connected);
  });

  if (indodaxExchange) {
    indodaxExchange.onWsStatus((connected) => riskManager.onWsStatus(connected));
  }

  const lastSnapshotAt = new Map<string, number>();
  await exchange.subscribeMarket(config.symbols, (ticker) => {
    const grid = grids.get(ticker.symbol);
    grid?.onBookTicker(ticker).catch((err) => {
      metrics.errorsTotal++;
      logger.error({ component: 'main', err }, 'onBookTicker failed');
    });

    const now = Date.now();
    const last = lastSnapshotAt.get(ticker.symbol) ?? 0;
    if (now - last >= SNAPSHOT_INTERVAL_MS) {
      lastSnapshotAt.set(ticker.symbol, now);
      ledger
        .recordMarketSnapshot({ symbol: ticker.symbol, bestBid: ticker.bestBid, bestAsk: ticker.bestAsk })
        .catch((err) => logger.warn({ component: 'main', err }, 'failed to record market snapshot'));
    }
  });

  await exchange.subscribeUserData((event) => {
    orderManager.handleExecutionReport(event).catch((err) => {
      metrics.errorsTotal++;
      logger.error({ component: 'main', err }, 'handleExecutionReport failed');
    });
  });

  const indodaxOrderManager = orderManagers.get('indodax');
  if (indodaxExchange && indodaxOrderManager) {
    await indodaxExchange.subscribeUserData((event) => {
      indodaxOrderManager.handleExecutionReport(event).catch((err) => {
        metrics.errorsTotal++;
        logger.error({ component: 'main', exchange: 'indodax', err }, 'handleExecutionReport failed');
      });
    });
  }

  scanner.start();

  // --- AOH: opportunity scanning + ranking + capital allocation across all configured exchanges ---
  const opportunityEngine = new OpportunityEngine();
  const safetyEngine = new SafetyEngine();
  const rankingEngine = new RankingEngine();
  const snapshotHistory = new Map<string, MarketSnapshot[]>();
  const latestSnapshots = new Map<string, MarketSnapshot>();
  const SNAPSHOT_HISTORY_LEN = 10;
  let latestTopFinalScore = 0;

  const opportunityScanners = new Map<string, OpportunityScanner>();
  for (const [name, ex] of aohExchanges) {
    opportunityScanners.set(
      name,
      new OpportunityScanner(ex, ledger, {
        exchangeName: name,
        quoteCurrencies: name === 'indodax' ? ['IDR'] : ['USDT'],
        alwaysInclude: name === 'indodax' ? ['usdtidr'] : [],
      }),
    );
  }

  const runOpportunityCycle = async (): Promise<void> => {
    const opportunities = [];
    const safetyScores = new Map<string, SafetyScore>();

    for (const [name, opportunityScanner] of opportunityScanners) {
      try {
        const snapshots = await opportunityScanner.runOnce();
        for (const snapshot of snapshots) {
          const key = opportunityKey(snapshot.exchange, snapshot.symbol);
          const history = snapshotHistory.get(key) ?? [];

          opportunities.push(opportunityEngine.computeOpportunity(snapshot, new Decimal(0), new Decimal(config.maxTradeNotional)));
          safetyScores.set(key, safetyEngine.computeSafety(snapshot, history));
          latestSnapshots.set(key, snapshot);

          history.push(snapshot);
          if (history.length > SNAPSHOT_HISTORY_LEN) history.shift();
          snapshotHistory.set(key, history);
        }
      } catch (err) {
        logger.error({ component: 'main', exchange: name, err }, 'opportunity scan cycle failed');
      }
    }

    const ranked = rankingEngine.rank(opportunities, safetyScores);
    for (const r of ranked) {
      await ledger.recordOpportunity({
        exchange: r.exchange,
        symbol: r.symbol,
        opportunityScore: r.opportunityScore,
        safetyScore: r.safetyScore,
        finalScore: r.finalScore,
      });
    }

    if (ranked.length > 0) {
      latestTopFinalScore = ranked[0].finalScore.toNumber();
      logger.info(
        {
          component: 'opportunity',
          top: ranked.slice(0, 5).map((r) => ({ exchange: r.exchange, symbol: r.symbol, finalScore: r.finalScore.toFixed(4) })),
        },
        'opportunity ranking updated',
      );
    }

    await capitalAllocator.allocate(ranked, latestSnapshots);
  };

  runOpportunityCycle().catch((err) => logger.error({ component: 'main', err }, 'initial opportunity cycle failed'));
  const opportunityTimer = setInterval(() => {
    runOpportunityCycle().catch((err) => logger.error({ component: 'main', err }, 'opportunity cycle failed'));
  }, config.opportunityScanIntervalMs);

  // --- AOH: periodic portfolio risk checks, exposure registration, and position timeouts ---
  const riskCycle = async (): Promise<void> => {
    await riskManager.checkDrawdown();
    await riskManager.checkPeriodStopLoss(new Date());
    await positionPool.checkTimeouts(Date.now());

    for (const grid of grids.values()) {
      riskManager.registerExposure(grid.id, grid.symbol, grid.getActiveNotional());
    }
    for (const pm of positionPool.getAll()) {
      riskManager.registerExposure(pm.id, pm.symbol, pm.getActiveNotional());
    }
  };

  riskCycle().catch((err) => logger.error({ component: 'main', err }, 'initial risk cycle failed'));
  const riskTimer = setInterval(() => {
    riskCycle().catch((err) => logger.error({ component: 'main', err }, 'risk cycle failed'));
  }, config.reconciliationIntervalMs);

  const metricsServer = startMetricsServer(config.metricsPort, {
    pnlNet: async () => (await ledger.getTotalNetPnl()).toNumber(),
    openOrders: () => config.symbols.reduce((sum, s) => sum + orderManager.getOpenOrdersForSymbol(s).length, 0),
    inventoryQuote: async () => {
      let total = new Decimal(0);
      for (const symbol of config.symbols) {
        const orders = orderManager.getOpenOrdersForSymbol(symbol);
        const refPrice = orders[0]?.price ?? new Decimal(0);
        if (refPrice.gt(0)) {
          total = total.plus(await riskManager.getInventoryQuote(symbol, refPrice));
        }
      }
      return total.toNumber();
    },
    openPositions: () => positionPool.getAll().length,
    activeExposureQuote: async () => {
      let total = new Decimal(0);
      for (const grid of grids.values()) total = total.plus(grid.getActiveNotional());
      for (const pm of positionPool.getAll()) total = total.plus(pm.getActiveNotional());
      return total.toNumber();
    },
    finalScoreTop: () => latestTopFinalScore,
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ component: 'main', signal }, 'shutting down');

    scanner.stop();
    clearInterval(opportunityTimer);
    clearInterval(riskTimer);
    metricsServer.close();

    for (const grid of grids.values()) {
      await grid.shutdown().catch((err) => logger.error({ component: 'main', err }, 'failed to shut down grid'));
    }
    for (const pm of positionPool.getAll()) {
      await pm.shutdown().catch((err) => logger.error({ component: 'main', err }, 'failed to shut down position'));
    }

    await sendTelegramAlert(`binance-mm-bot shutting down (${signal})`);
    await ledger.close();
    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  await sendTelegramAlert(`binance-mm-bot started (testnet=${config.useTestnet}, dryRun=${config.dryRun}, symbols=${config.symbols.join(',')})`);
}

main().catch((err) => {
  logger.error({ component: 'main', err }, 'fatal error during startup');
  process.exit(1);
});
