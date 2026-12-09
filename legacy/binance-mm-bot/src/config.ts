import { z } from 'zod';

const envSchema = z.object({
  USE_TESTNET: z
    .string()
    .default('true')
    .transform((v) => v.toLowerCase() !== 'false'),
  BINANCE_API_KEY: z.string().min(1, 'BINANCE_API_KEY is required'),
  BINANCE_API_PRIVATE_KEY: z.string().min(1, 'BINANCE_API_PRIVATE_KEY is required'),

  SYMBOLS: z
    .string()
    .default('BTCUSDT')
    .transform((v) => v.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)),
  GRID_SPACING_PCT: z.coerce.number().default(0.004),
  GRID_LEVELS: z.coerce.number().int().min(1).default(3),
  ORDER_QTY_BASE: z.string().default('0.001'),
  MAX_INVENTORY_QUOTE: z.coerce.number().default(200),
  DRAWDOWN_STOP_PCT: z.coerce.number().default(0.1),
  DRY_RUN: z
    .string()
    .default('true')
    .transform((v) => v.toLowerCase() !== 'false'),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

  METRICS_PORT: z.coerce.number().default(9090),
  LOG_LEVEL: z.string().default('info'),
  LOG_DIR: z.string().optional().default(''),

  TELEGRAM_BOT_TOKEN: z.string().optional().default(''),
  TELEGRAM_CHAT_ID: z.string().optional().default(''),

  // --- AOH: scanner & universe ---
  OPPORTUNITY_SCAN_INTERVAL_MS: z.coerce.number().default(7000),
  MIN_UNIVERSE_VOLUME_USDT: z.coerce.number().default(5000000),
  // V1 default; needs calibration (~ MIN_UNIVERSE_VOLUME_USDT converted via usdtidr)
  MIN_UNIVERSE_VOLUME_IDR: z.coerce.number().default(500000000),
  VOLATILITY_WINDOW_MS: z.coerce.number().default(900000),
  DEPTH_RANGE_PCT: z.coerce.number().default(0.005),

  // --- Opportunity Engine (V1 — perlu kalibrasi) ---
  TARGET_SPREAD_PCT: z.coerce.number().default(0.004),
  TARGET_VOLATILITY: z.coerce.number().default(0.01),
  VOLUME_NORM_REF_USDT: z.coerce.number().default(50000000),
  MIN_DEPTH_QUOTE: z.coerce.number().default(10000),
  ROUNDTRIP_FEE_PCT: z.coerce.number().default(0.002),

  // --- Safety Engine ---
  SPREAD_ANOMALY_PCT: z.coerce.number().default(0.02),
  MAX_SAFE_VOLATILITY: z.coerce.number().default(0.03),
  PUMP_THRESHOLD_PCT: z.coerce.number().default(0.15),

  // --- Capital Allocator ---
  MIN_FINAL_SCORE_TO_TRADE: z.coerce.number().default(0.5),
  EXIT_SCORE_THRESHOLD: z.coerce.number().default(0.2),
  TOP_N_OPPORTUNITIES: z.coerce.number().int().default(3),
  ALLOCATION_WEIGHTS: z
    .string()
    .default('0.7,0.2,0.1')
    .transform((v) => v.split(',').map((s) => Number(s.trim())).filter((n) => !Number.isNaN(n))),
  ACTIVE_CAPITAL_PCT: z.coerce.number().default(0.5),
  MIN_TRADE_NOTIONAL: z.coerce.number().default(10),
  MAX_TRADE_NOTIONAL: z.coerce.number().default(100),

  // --- Tiered Risk Manager ---
  MAX_EXPOSURE_PER_PAIR_PCT: z.coerce.number().default(0.25),
  MAX_ACTIVE_EXPOSURE_PCT: z.coerce.number().default(0.5),
  DAILY_STOPLOSS_PCT: z.coerce.number().default(0.01),
  WEEKLY_STOPLOSS_PCT: z.coerce.number().default(0.03),
  MONTHLY_STOPLOSS_PCT: z.coerce.number().default(0.05),
  POSITION_TIMEOUT_SOFT_MS: z.coerce.number().default(14400000),
  POSITION_TIMEOUT_HARD_MS: z.coerce.number().default(86400000),

  // --- Reconciliation / kill switch ---
  RECONCILIATION_INTERVAL_MS: z.coerce.number().default(60000),

  // --- Multi-exchange (Binance + Indodax) ---
  EXCHANGES: z
    .string()
    .default('binance')
    .transform((v) => v.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)),
  EQUITY_BASE_CURRENCY: z.string().default('USDT'),
  INDODAX_API_KEY: z.string().optional().default(''),
  INDODAX_SECRET: z.string().optional().default(''),
  INDODAX_MARKET_POLL_INTERVAL_MS: z.coerce.number().default(3000),
  INDODAX_USERDATA_POLL_INTERVAL_MS: z.coerce.number().default(5000),
  INDODAX_POLL_FAILURE_THRESHOLD: z.coerce.number().int().default(5),
  INDODAX_DRY_RUN: z
    .string()
    .default('true')
    .transform((v) => v.toLowerCase() !== 'false'),
});

function loadConfig() {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  const env = parsed.data;

  // PEM with literal "\n" in env var must be converted to real newlines
  const privateKey = env.BINANCE_API_PRIVATE_KEY.replace(/\\n/g, '\n');

  return {
    useTestnet: env.USE_TESTNET,
    apiKey: env.BINANCE_API_KEY,
    apiPrivateKey: privateKey,

    symbols: env.SYMBOLS,
    gridSpacingPct: env.GRID_SPACING_PCT,
    gridLevels: env.GRID_LEVELS,
    orderQtyBase: env.ORDER_QTY_BASE,
    maxInventoryQuote: env.MAX_INVENTORY_QUOTE,
    drawdownStopPct: env.DRAWDOWN_STOP_PCT,
    dryRun: env.DRY_RUN,

    databaseUrl: env.DATABASE_URL,

    metricsPort: env.METRICS_PORT,
    logLevel: env.LOG_LEVEL,
    logDir: env.LOG_DIR || undefined,

    telegramBotToken: env.TELEGRAM_BOT_TOKEN,
    telegramChatId: env.TELEGRAM_CHAT_ID,

    // --- AOH: scanner & universe ---
    opportunityScanIntervalMs: env.OPPORTUNITY_SCAN_INTERVAL_MS,
    minUniverseVolumeUsdt: env.MIN_UNIVERSE_VOLUME_USDT,
    minUniverseVolumeIdr: env.MIN_UNIVERSE_VOLUME_IDR,
    volatilityWindowMs: env.VOLATILITY_WINDOW_MS,
    depthRangePct: env.DEPTH_RANGE_PCT,

    // --- Opportunity Engine ---
    targetSpreadPct: env.TARGET_SPREAD_PCT,
    targetVolatility: env.TARGET_VOLATILITY,
    volumeNormRefUsdt: env.VOLUME_NORM_REF_USDT,
    minDepthQuote: env.MIN_DEPTH_QUOTE,
    roundtripFeePct: env.ROUNDTRIP_FEE_PCT,

    // --- Safety Engine ---
    spreadAnomalyPct: env.SPREAD_ANOMALY_PCT,
    maxSafeVolatility: env.MAX_SAFE_VOLATILITY,
    pumpThresholdPct: env.PUMP_THRESHOLD_PCT,

    // --- Capital Allocator ---
    minFinalScoreToTrade: env.MIN_FINAL_SCORE_TO_TRADE,
    exitScoreThreshold: env.EXIT_SCORE_THRESHOLD,
    topNOpportunities: env.TOP_N_OPPORTUNITIES,
    allocationWeights: env.ALLOCATION_WEIGHTS,
    activeCapitalPct: env.ACTIVE_CAPITAL_PCT,
    minTradeNotional: env.MIN_TRADE_NOTIONAL,
    maxTradeNotional: env.MAX_TRADE_NOTIONAL,

    // --- Tiered Risk Manager ---
    maxExposurePerPairPct: env.MAX_EXPOSURE_PER_PAIR_PCT,
    maxActiveExposurePct: env.MAX_ACTIVE_EXPOSURE_PCT,
    dailyStoplossPct: env.DAILY_STOPLOSS_PCT,
    weeklyStoplossPct: env.WEEKLY_STOPLOSS_PCT,
    monthlyStoplossPct: env.MONTHLY_STOPLOSS_PCT,
    positionTimeoutSoftMs: env.POSITION_TIMEOUT_SOFT_MS,
    positionTimeoutHardMs: env.POSITION_TIMEOUT_HARD_MS,

    // --- Reconciliation / kill switch ---
    reconciliationIntervalMs: env.RECONCILIATION_INTERVAL_MS,

    // --- Multi-exchange (Binance + Indodax) ---
    exchanges: env.EXCHANGES,
    equityBaseCurrency: env.EQUITY_BASE_CURRENCY,
    indodaxApiKey: env.INDODAX_API_KEY,
    indodaxSecret: env.INDODAX_SECRET,
    indodaxMarketPollIntervalMs: env.INDODAX_MARKET_POLL_INTERVAL_MS,
    indodaxUserDataPollIntervalMs: env.INDODAX_USERDATA_POLL_INTERVAL_MS,
    indodaxPollFailureThreshold: env.INDODAX_POLL_FAILURE_THRESHOLD,
    indodaxDryRun: env.INDODAX_DRY_RUN,
  };
}

export const config = loadConfig();
export type Config = typeof config;
