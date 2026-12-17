import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { Pool } from 'pg';
import { Decimal } from 'decimal.js';
import type { ExchangeOrder, ExecutionReportEvent, Position, PositionStatus } from '../types.js';
import { config } from '../config.js';
import { logger } from '../logger.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

export class Ledger {
  constructor(private pool: Pool) {}

  static create(): Ledger {
    const pool = new Pool({ connectionString: config.databaseUrl });
    return new Ledger(pool);
  }

  async init(): Promise<void> {
    const sqlPath = join(__dirname, '..', '..', 'sql', 'init.sql');
    const sql = readFileSync(sqlPath, 'utf-8');
    await this.pool.query(sql);
    logger.info({ component: 'ledger' }, 'schema ensured');
  }

  async recordOrder(order: ExchangeOrder): Promise<void> {
    await this.pool.query(
      `INSERT INTO orders (client_order_id, order_id, symbol, side, price, qty, type, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (client_order_id) DO UPDATE
         SET order_id = EXCLUDED.order_id,
             status = EXCLUDED.status,
             ts_updated = now()`,
      [order.clientOrderId, order.orderId, order.symbol, order.side, order.price.toString(), order.qty.toString(), order.type, order.status],
    );
  }

  async updateOrderStatus(clientOrderId: string, status: string): Promise<void> {
    await this.pool.query(
      `UPDATE orders SET status = $2, ts_updated = now() WHERE client_order_id = $1`,
      [clientOrderId, status],
    );
  }

  async recordFill(event: ExecutionReportEvent): Promise<number> {
    const result = await this.pool.query<{ id: number }>(
      `INSERT INTO fills (order_id, client_order_id, symbol, side, price, qty, commission, commission_asset, is_maker, ts)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, to_timestamp($10 / 1000.0))
       RETURNING id`,
      [
        event.orderId,
        event.clientOrderId,
        event.symbol,
        event.side,
        event.lastExecutedPrice.toString(),
        event.lastExecutedQty.toString(),
        event.commission.toString(),
        event.commissionAsset,
        event.isMaker,
        event.tradeTime,
      ],
    );
    return result.rows[0].id;
  }

  async recordCycle(params: {
    symbol: string;
    entryFillId: number;
    exitFillId: number;
    grossPnl: Decimal;
    netPnl: Decimal;
    holdingTimeMs: number;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO cycles (symbol, entry_fill_id, exit_fill_id, gross_pnl, net_pnl, holding_time_ms)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        params.symbol,
        params.entryFillId,
        params.exitFillId,
        params.grossPnl.toString(),
        params.netPnl.toString(),
        params.holdingTimeMs,
      ],
    );
  }

  async recordMarketSnapshot(params: {
    exchange?: string;
    symbol: string;
    bestBid: Decimal;
    bestAsk: Decimal;
    vol24h?: Decimal;
    tradeCount24h?: Decimal;
    volatility?: Decimal;
    depthBidQuote?: Decimal;
    depthAskQuote?: Decimal;
  }): Promise<void> {
    const mid = params.bestBid.plus(params.bestAsk).dividedBy(2);
    const spread = params.bestAsk.minus(params.bestBid);
    await this.pool.query(
      `INSERT INTO market_snapshots (symbol, best_bid, best_ask, spread, mid, vol_24h, exchange, trade_count_24h, volatility, depth_bid_quote, depth_ask_quote)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        params.symbol,
        params.bestBid.toString(),
        params.bestAsk.toString(),
        spread.toString(),
        mid.toString(),
        params.vol24h?.toString() ?? null,
        params.exchange ?? 'binance',
        params.tradeCount24h?.toString() ?? null,
        params.volatility?.toString() ?? null,
        params.depthBidQuote?.toString() ?? null,
        params.depthAskQuote?.toString() ?? null,
      ],
    );
  }

  async recordOpportunity(params: {
    exchange: string;
    symbol: string;
    opportunityScore: Decimal;
    safetyScore: Decimal;
    finalScore: Decimal;
    components?: unknown;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO opportunities (exchange, symbol, opportunity_score, safety_score, final_score, components)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        params.exchange,
        params.symbol,
        params.opportunityScore.toString(),
        params.safetyScore.toString(),
        params.finalScore.toString(),
        params.components ? JSON.stringify(params.components) : null,
      ],
    );
  }

  async insertPosition(params: {
    exchange: string;
    symbol: string;
    strategy: string;
    side: string;
    status: PositionStatus;
    entryClientOrderId?: string;
    qty: Decimal;
    finalScoreAtEntry?: Decimal;
  }): Promise<number> {
    const result = await this.pool.query<{ id: number }>(
      `INSERT INTO positions (exchange, symbol, strategy, side, status, entry_client_order_id, qty, final_score_at_entry)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        params.exchange,
        params.symbol,
        params.strategy,
        params.side,
        params.status,
        params.entryClientOrderId ?? null,
        params.qty.toString(),
        params.finalScoreAtEntry?.toString() ?? null,
      ],
    );
    return result.rows[0].id;
  }

  async updatePosition(
    id: number,
    fields: Partial<{
      status: PositionStatus;
      exitClientOrderId: string | null;
      entryPrice: Decimal | null;
      filledQty: Decimal;
      realizedPnl: Decimal | null;
      closedAt: number | null;
    }>,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE positions SET
         status = COALESCE($2, status),
         exit_client_order_id = COALESCE($3, exit_client_order_id),
         entry_price = COALESCE($4, entry_price),
         filled_qty = COALESCE($5, filled_qty),
         realized_pnl = COALESCE($6, realized_pnl),
         closed_at = COALESCE($7, closed_at)
       WHERE id = $1`,
      [
        id,
        fields.status ?? null,
        fields.exitClientOrderId ?? null,
        fields.entryPrice?.toString() ?? null,
        fields.filledQty?.toString() ?? null,
        fields.realizedPnl?.toString() ?? null,
        fields.closedAt ? new Date(fields.closedAt).toISOString() : null,
      ],
    );
  }

  async getOpenPositions(): Promise<Position[]> {
    const result = await this.pool.query(
      `SELECT id, exchange, symbol, side, status, entry_client_order_id, exit_client_order_id,
              entry_price, qty, filled_qty, final_score_at_entry, realized_pnl,
              extract(epoch from opened_at) * 1000 AS opened_at,
              extract(epoch from closed_at) * 1000 AS closed_at
       FROM positions WHERE status != 'CLOSED'`,
    );
    return result.rows.map((r) => ({
      id: r.id,
      exchange: r.exchange,
      symbol: r.symbol,
      side: r.side,
      status: r.status,
      entryClientOrderId: r.entry_client_order_id,
      exitClientOrderId: r.exit_client_order_id,
      entryPrice: r.entry_price !== null ? new Decimal(r.entry_price) : null,
      qty: new Decimal(r.qty),
      filledQty: new Decimal(r.filled_qty),
      openedAt: Math.round(r.opened_at),
      closedAt: r.closed_at !== null ? Math.round(r.closed_at) : null,
      realizedPnl: r.realized_pnl !== null ? new Decimal(r.realized_pnl) : null,
      finalScoreAtEntry: r.final_score_at_entry !== null ? new Decimal(r.final_score_at_entry) : new Decimal(0),
    }));
  }

  async upsertDailyPnl(params: {
    date: string;
    startEquity: Decimal;
    endEquity?: Decimal;
    realizedPnl?: Decimal;
    maxDrawdownPct?: Decimal;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO daily_pnl (date, start_equity, end_equity, realized_pnl, max_drawdown_pct)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (date) DO UPDATE SET
         end_equity = COALESCE(EXCLUDED.end_equity, daily_pnl.end_equity),
         realized_pnl = EXCLUDED.realized_pnl,
         max_drawdown_pct = COALESCE(EXCLUDED.max_drawdown_pct, daily_pnl.max_drawdown_pct)`,
      [
        params.date,
        params.startEquity.toString(),
        params.endEquity?.toString() ?? null,
        (params.realizedPnl ?? new Decimal(0)).toString(),
        params.maxDrawdownPct?.toString() ?? null,
      ],
    );
  }

  async upsertMonthlyPnl(params: {
    month: string;
    startEquity: Decimal;
    endEquity?: Decimal;
    realizedPnl?: Decimal;
    maxDrawdownPct?: Decimal;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO monthly_pnl (month, start_equity, end_equity, realized_pnl, max_drawdown_pct)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (month) DO UPDATE SET
         end_equity = COALESCE(EXCLUDED.end_equity, monthly_pnl.end_equity),
         realized_pnl = EXCLUDED.realized_pnl,
         max_drawdown_pct = COALESCE(EXCLUDED.max_drawdown_pct, monthly_pnl.max_drawdown_pct)`,
      [
        params.month,
        params.startEquity.toString(),
        params.endEquity?.toString() ?? null,
        (params.realizedPnl ?? new Decimal(0)).toString(),
        params.maxDrawdownPct?.toString() ?? null,
      ],
    );
  }

  async getDailyPnl(date: string): Promise<{ startEquity: Decimal; realizedPnl: Decimal } | null> {
    const result = await this.pool.query<{ start_equity: string; realized_pnl: string }>(
      `SELECT start_equity, realized_pnl FROM daily_pnl WHERE date = $1`,
      [date],
    );
    if (result.rows.length === 0) return null;
    return { startEquity: new Decimal(result.rows[0].start_equity), realizedPnl: new Decimal(result.rows[0].realized_pnl) };
  }

  async getMonthlyPnl(month: string): Promise<{ startEquity: Decimal; realizedPnl: Decimal } | null> {
    const result = await this.pool.query<{ start_equity: string; realized_pnl: string }>(
      `SELECT start_equity, realized_pnl FROM monthly_pnl WHERE month = $1`,
      [month],
    );
    if (result.rows.length === 0) return null;
    return { startEquity: new Decimal(result.rows[0].start_equity), realizedPnl: new Decimal(result.rows[0].realized_pnl) };
  }

  async recordSystemEvent(type: string, severity: 'info' | 'warning' | 'critical', message?: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO system_events (type, severity, message) VALUES ($1, $2, $3)`,
      [type, severity, message ?? null],
    );
  }

  async recordScannerScore(params: {
    symbol: string;
    score: Decimal;
    compVolume: Decimal;
    compSpread: Decimal;
    compVolatility: Decimal;
    rank: number;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO scanner_scores (symbol, score, comp_volume, comp_spread, comp_volatility, rank)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [params.symbol, params.score.toString(), params.compVolume.toString(), params.compSpread.toString(), params.compVolatility.toString(), params.rank],
    );
  }

  async recordMlEvent(params: {
    symbol: string;
    clientOrderId?: string;
    spreadAtQuote?: Decimal;
    volatility5m?: Decimal;
    volatility15m?: Decimal;
    volatility60m?: Decimal;
    volumeRecent?: Decimal;
    orderbookImbalance?: Decimal;
    timeToFillMs?: number;
    didFill?: boolean;
    inventoryAtEvent?: Decimal;
    holdingTimeMs?: number;
    netPnlCycle?: Decimal;
    trendSlopeShort?: Decimal;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO ml_dataset (
         symbol, client_order_id, spread_at_quote, volatility_5m, volatility_15m, volatility_60m,
         volume_recent, orderbook_imbalance, time_to_fill_ms, did_fill, inventory_at_event,
         holding_time_ms, net_pnl_cycle, trend_slope_short
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        params.symbol,
        params.clientOrderId ?? null,
        params.spreadAtQuote?.toString() ?? null,
        params.volatility5m?.toString() ?? null,
        params.volatility15m?.toString() ?? null,
        params.volatility60m?.toString() ?? null,
        params.volumeRecent?.toString() ?? null,
        params.orderbookImbalance?.toString() ?? null,
        params.timeToFillMs ?? null,
        params.didFill ?? null,
        params.inventoryAtEvent?.toString() ?? null,
        params.holdingTimeMs ?? null,
        params.netPnlCycle?.toString() ?? null,
        params.trendSlopeShort?.toString() ?? null,
      ],
    );
  }

  async getTotalNetPnl(): Promise<Decimal> {
    const result = await this.pool.query<{ total: string }>(
      `SELECT COALESCE(SUM(net_pnl), 0) AS total FROM cycles`,
    );
    return new Decimal(result.rows[0].total);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
