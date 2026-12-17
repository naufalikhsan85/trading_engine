import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

  PAPER_TRADING: z.coerce.boolean().default(true),

  BINANCE_API_KEY: z.string().default(''),
  BINANCE_PRIVATE_KEY: z.string().default(''),
  BINANCE_USE_TESTNET: z.coerce.boolean().default(true),
  BINANCE_MAINNET_API_KEY: z.string().default(''),

  /**
   * Safety gate: real-money mainnet trading is refused at startup unless this is explicitly true.
   * Prevents an accidental BINANCE_USE_TESTNET=false from trading real funds without confirmation.
   */
  ALLOW_MAINNET_LIVE: z.coerce.boolean().default(false),

  INDODAX_API_KEY: z.string().default(''),
  INDODAX_API_SECRET: z.string().default(''),

  TELEGRAM_BOT_TOKEN: z.string().default(''),
  TELEGRAM_CHAT_ID: z.string().default(''),

  SCANNER_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  SCANNER_BINANCE_SYMBOLS: z.string().default('BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT'),
  SCANNER_INDODAX_SYMBOLS: z.string().default('btc_idr,eth_idr,sol_idr'),

  PORTFOLIO_SNAPSHOT_INTERVAL_MS: z.coerce.number().int().positive().default(300_000),
  PORTFOLIO_IDR_PER_USDT: z.coerce.number().positive().default(15_800),
  /** Starting virtual capital (USDT) for the self-contained paper-trading ledger. */
  PORTFOLIO_PAPER_STARTING_CAPITAL: z.coerce.number().positive().default(10_000),

  RISK_EVAL_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),

  EXECUTION_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  ORDER_TRACKING_INTERVAL_MS: z.coerce.number().int().positive().default(30_000),

  HEALTH_CHECK_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  RECONCILIATION_INTERVAL_MS: z.coerce.number().int().positive().default(300_000),

  PORTAL_ADMIN_USER: z.string().default('admin'),
  PORTAL_ADMIN_PASSWORD: z.string().default(''),
  PORTAL_SESSION_SECRET: z.string().default(''),
});

export type AppConfig = Readonly<z.infer<typeof envSchema>>;

function loadConfig(): AppConfig {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  return Object.freeze(parsed.data);
}

export const config: AppConfig = loadConfig();
