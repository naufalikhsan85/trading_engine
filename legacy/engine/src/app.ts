import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import formbody from '@fastify/formbody';
import secureSession from '@fastify/secure-session';
import view from '@fastify/view';
import ejs from 'ejs';
import { config } from './config/config.js';
import { logger, loggerOptions } from './shared/utils/logger.js';
import { registerHealthRoutes } from './health/health.controller.js';
import { registerAuthRoutes } from './portal/auth/auth.controller.js';
import { registerDashboardRoutes } from './portal/dashboard/dashboard.controller.js';
import { registerSettingsRoutes } from './portal/settings/settings.controller.js';
import { registerPlaceholderRoutes } from './portal/placeholder.controller.js';
import { registerAuditLogsRoutes } from './portal/auditLogs.controller.js';
import { registerBotControlsRoutes } from './portal/botControls.controller.js';
import { registerScannerRoutes } from './scanner/scanner.controller.js';
import { ScannerService } from './scanner/scanner.service.js';
import { ScannerScheduler } from './scanner/scanner.scheduler.js';
import { MarketSnapshotsRepository } from './db/repositories/marketSnapshotsRepository.js';
import { OpportunitiesRepository } from './db/repositories/opportunitiesRepository.js';
import { RankingsRepository } from './db/repositories/rankingsRepository.js';
import { PositionsRepository } from './db/repositories/positionsRepository.js';
import { PortfolioSnapshotsRepository } from './db/repositories/portfolioSnapshotsRepository.js';
import { SettingsRepository } from './db/repositories/settingsRepository.js';
import { db, pool } from './db/client.js';
import { BinanceExchange } from './exchange/binance/binanceExchange.js';
import { IndodaxExchange } from './exchange/indodax/indodaxExchange.js';
import { FeatureEngineService } from './feature/feature.service.js';
import { RankingEngineService } from './ranking/ranking.service.js';
import { registerRankingRoutes } from './ranking/ranking.controller.js';
import { PortfolioService } from './portfolio/portfolio.service.js';
import { PortfolioScheduler } from './portfolio/portfolio.scheduler.js';
import { registerPortfolioRoutes } from './portfolio/portfolio.controller.js';
import { CurrencyConverter } from './portfolio/conversion.js';
import { DailyPnlRepository } from './db/repositories/dailyPnlRepository.js';
import { MonthlyPnlRepository } from './db/repositories/monthlyPnlRepository.js';
import { BotStateRepository } from './db/repositories/botStateRepository.js';
import { SystemEventsRepository } from './db/repositories/systemEventsRepository.js';
import { RiskEngineService } from './risk/risk.service.js';
import { RiskScheduler } from './risk/risk.scheduler.js';
import { registerRiskRoutes } from './risk/risk.controller.js';
import { OrdersRepository } from './db/repositories/ordersRepository.js';
import { FillsRepository } from './db/repositories/fillsRepository.js';
import { PositionEventsRepository } from './db/repositories/positionEventsRepository.js';
import { TradeJournalRepository } from './db/repositories/tradeJournalRepository.js';
import { AuditLogsRepository } from './db/repositories/auditLogsRepository.js';
import { PositionManagerService } from './execution/position.service.js';
import { ExecutionEngineService } from './execution/execution.service.js';
import { OrderTrackingService } from './execution/orderTracking.service.js';
import { BootRecoveryService } from './execution/bootRecovery.service.js';
import { WatchdogService } from './health/watchdog.service.js';
import { ExecutionScheduler, OrderTrackingScheduler } from './execution/execution.scheduler.js';
import { SettingsService } from './portal/settings/settings.service.js';
import { registerPositionsRoutes } from './execution/positions.controller.js';
import { BalancesRepository } from './db/repositories/balancesRepository.js';
import { ExchangeHealthRepository } from './db/repositories/exchangeHealthRepository.js';
import { ReconciliationLogsRepository } from './db/repositories/reconciliationLogsRepository.js';
import { HealthMonitorService } from './health/healthMonitor.service.js';
import { ReconciliationEngineService } from './health/reconciliation.service.js';
import { HealthMonitorScheduler, ReconciliationScheduler } from './health/health.scheduler.js';
import { registerExchangeHealthRoutes } from './health/exchangeHealth.controller.js';
import { registerSystemEventsRoutes } from './health/systemEvents.controller.js';
import { TelegramService } from './notifications/telegram.service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function buildApp(): ReturnType<typeof Fastify> {
  const app = Fastify({ logger: loggerOptions });

  app.register(formbody);
  app.register(secureSession, {
    cookieName: 'aoh_session',
    key: Buffer.from(config.PORTAL_SESSION_SECRET, 'hex'),
    cookie: { path: '/', httpOnly: true, secure: config.NODE_ENV === 'production' },
  });
  app.register(view, {
    engine: { ejs },
    root: path.join(__dirname, 'portal', 'views'),
  });

  registerHealthRoutes(app);
  registerAuthRoutes(app);
  registerDashboardRoutes(app);
  registerSettingsRoutes(app);
  registerPlaceholderRoutes(app);
  registerScannerRoutes(app);
  registerRankingRoutes(app);
  registerPortfolioRoutes(app);
  registerRiskRoutes(app);
  registerPositionsRoutes(app);
  registerExchangeHealthRoutes(app);
  registerSystemEventsRoutes(app);
  registerAuditLogsRoutes(app);
  registerBotControlsRoutes(app);

  return app;
}

function startRisk(): RiskScheduler {
  const riskEngine = new RiskEngineService(
    new PortfolioSnapshotsRepository(db),
    new PositionsRepository(db),
    new DailyPnlRepository(db),
    new MonthlyPnlRepository(db),
    new BotStateRepository(db),
    new SystemEventsRepository(db),
    new SettingsRepository(db),
    new CurrencyConverter(new MarketSnapshotsRepository(db)),
    new TelegramService(),
  );
  const scheduler = new RiskScheduler(riskEngine, config.RISK_EVAL_INTERVAL_MS);
  scheduler.start();
  return scheduler;
}

function startPortfolio(): PortfolioScheduler {
  const portfolioService = new PortfolioService(
    [new BinanceExchange(), new IndodaxExchange()],
    new MarketSnapshotsRepository(db),
    new PositionsRepository(db),
    new PortfolioSnapshotsRepository(db),
    new SettingsRepository(db),
    config.PORTFOLIO_PAPER_STARTING_CAPITAL,
  );
  const scheduler = new PortfolioScheduler(portfolioService, config.PORTFOLIO_SNAPSHOT_INTERVAL_MS);
  scheduler.start();
  return scheduler;
}

function startExecution(): ExecutionScheduler {
  const exchanges = [new BinanceExchange(), new IndodaxExchange()];
  const positionManager = new PositionManagerService(new PositionsRepository(db), new PositionEventsRepository(db));
  const riskEngine = new RiskEngineService(
    new PortfolioSnapshotsRepository(db),
    new PositionsRepository(db),
    new DailyPnlRepository(db),
    new MonthlyPnlRepository(db),
    new BotStateRepository(db),
    new SystemEventsRepository(db),
    new SettingsRepository(db),
    new CurrencyConverter(new MarketSnapshotsRepository(db)),
    new TelegramService(),
  );
  const executionEngine = new ExecutionEngineService(
    exchanges,
    new MarketSnapshotsRepository(db),
    new OpportunitiesRepository(db),
    new RankingsRepository(db),
    new PositionsRepository(db),
    positionManager,
    new OrdersRepository(db),
    new FillsRepository(db),
    new TradeJournalRepository(db),
    new PortfolioSnapshotsRepository(db),
    riskEngine,
    new BotStateRepository(db),
    new SettingsRepository(db),
    new AuditLogsRepository(db),
    new TelegramService(),
  );
  const scheduler = new ExecutionScheduler(executionEngine, config.EXECUTION_INTERVAL_MS);
  scheduler.start();
  return scheduler;
}

function startOrderTracking(): OrderTrackingScheduler {
  const exchanges = [new BinanceExchange(), new IndodaxExchange()];
  const positionManager = new PositionManagerService(new PositionsRepository(db), new PositionEventsRepository(db));
  const orderTracking = new OrderTrackingService(
    exchanges,
    new OrdersRepository(db),
    new FillsRepository(db),
    new PositionsRepository(db),
    positionManager,
    new TradeJournalRepository(db),
    new AuditLogsRepository(db),
    new TelegramService(),
  );
  const scheduler = new OrderTrackingScheduler(orderTracking, config.ORDER_TRACKING_INTERVAL_MS);
  scheduler.start();
  return scheduler;
}

function startHealthMonitor(): HealthMonitorScheduler {
  const healthMonitor = new HealthMonitorService(
    [new BinanceExchange(), new IndodaxExchange()],
    new ExchangeHealthRepository(db),
    new SystemEventsRepository(db),
    new TelegramService(),
  );
  const scheduler = new HealthMonitorScheduler(healthMonitor, config.HEALTH_CHECK_INTERVAL_MS);
  scheduler.start();
  return scheduler;
}

function startReconciliation(): ReconciliationScheduler {
  const reconciliation = new ReconciliationEngineService(
    [new BinanceExchange(), new IndodaxExchange()],
    new OrdersRepository(db),
    new PositionsRepository(db),
    new BalancesRepository(db),
    new ReconciliationLogsRepository(db),
    new BotStateRepository(db),
    new SystemEventsRepository(db),
    new TelegramService(),
  );
  const scheduler = new ReconciliationScheduler(reconciliation, config.RECONCILIATION_INTERVAL_MS);
  scheduler.start();
  return scheduler;
}

function startScanner(): ScannerScheduler {
  const featureEngine = new FeatureEngineService(
    new MarketSnapshotsRepository(db),
    new OpportunitiesRepository(db),
  );
  const rankingEngine = new RankingEngineService(
    new RankingsRepository(db),
    config.SCANNER_INTERVAL_MS,
  );
  const scannerService = new ScannerService(
    [new BinanceExchange(), new IndodaxExchange()],
    new MarketSnapshotsRepository(db),
    {
      BINANCE: config.SCANNER_BINANCE_SYMBOLS.split(',').map((s) => s.trim()),
      INDODAX: config.SCANNER_INDODAX_SYMBOLS.split(',').map((s) => s.trim()),
    },
    featureEngine,
    rankingEngine,
  );
  const scheduler = new ScannerScheduler(scannerService, config.SCANNER_INTERVAL_MS);
  scheduler.start();
  return scheduler;
}

/**
 * Refuses to boot against real-money Binance mainnet unless explicitly authorized. The only thing
 * separating simulation from real funds is BINANCE_USE_TESTNET; this gate forces a deliberate
 * ALLOW_MAINNET_LIVE=true so a stray config flag can't trade real money by accident.
 */
function assertLiveTradingGuards(): void {
  if (!config.BINANCE_USE_TESTNET && !config.ALLOW_MAINNET_LIVE) {
    throw new Error(
      'Refusing to start: BINANCE_USE_TESTNET=false points at real-money Binance mainnet but ' +
        'ALLOW_MAINNET_LIVE is not true. Set ALLOW_MAINNET_LIVE=true to confirm real-money trading, ' +
        'or BINANCE_USE_TESTNET=true to stay on testnet.',
    );
  }
  if (!config.BINANCE_USE_TESTNET) {
    logger.warn('⚠️  LIVE MAINNET MODE: trading against real-money Binance. Ensure API keys have withdrawal DISABLED.');
  }
}

/** Heartbeat older than this on boot means the bot was genuinely offline (not a quick restart). */
const HEARTBEAT_STALE_MS = 120_000;

interface StoppableScheduler {
  stop(): void;
}

/**
 * On SIGTERM/SIGINT, stop schedulers cleanly and alert the operator that software-side stop-losses
 * are going offline (open positions become unprotected until restart), then close the DB pool.
 */
function registerGracefulShutdown(schedulers: StoppableScheduler[]): void {
  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.warn({ signal }, 'Graceful shutdown: stopping schedulers');
    for (const scheduler of schedulers) scheduler.stop();
    void new TelegramService()
      .sendMessage('⚠️ AOH bot shutting down — open positions are NOT protected by software stop-losses until restart.')
      .finally(() => {
        void pool.end().finally(() => process.exit(0));
      });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

async function start(): Promise<void> {
  const app = buildApp();
  try {
    assertLiveTradingGuards();
    await new SettingsService(new SettingsRepository(db)).getOrCreate();

    // Recover any orphan/PENDING orders from a previous crash BEFORE schedulers start trading.
    await new BootRecoveryService(
      [new BinanceExchange(), new IndodaxExchange()],
      new OrdersRepository(db),
    ).recover();

    // Alert if the bot was offline (heartbeat stale) while live positions were open & unprotected.
    await new WatchdogService(
      new BotStateRepository(db),
      new PositionsRepository(db),
      new TelegramService(),
      HEARTBEAT_STALE_MS,
    ).checkDowntimeOnBoot(new Date());

    await app.listen({ port: config.PORT, host: '0.0.0.0' });
    logger.info(`AOH server listening on port ${config.PORT}`);
    const schedulers: StoppableScheduler[] = [
      startScanner(),
      startPortfolio(),
      startRisk(),
      startExecution(),
      startOrderTracking(),
      startHealthMonitor(),
      startReconciliation(),
    ];
    registerGracefulShutdown(schedulers);
  } catch (err) {
    logger.error(err, 'Failed to start server');
    process.exit(1);
  }
}

start();
