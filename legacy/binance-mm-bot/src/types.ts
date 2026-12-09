import { Decimal } from 'decimal.js';

Decimal.set({ precision: 30, rounding: Decimal.ROUND_DOWN });

export type Side = 'BUY' | 'SELL';

export interface SymbolFilters {
  symbol: string;
  tickSize: Decimal;
  stepSize: Decimal;
  minNotional: Decimal;
  minQty: Decimal;
}

export interface Balance {
  asset: string;
  free: Decimal;
  locked: Decimal;
}

export interface OrderIntent {
  symbol: string;
  side: Side;
  price: Decimal;
  qty: Decimal;
  clientOrderId: string;
}

export type OrderStatus =
  | 'NEW'
  | 'PARTIALLY_FILLED'
  | 'FILLED'
  | 'CANCELED'
  | 'PENDING_CANCEL'
  | 'REJECTED'
  | 'EXPIRED';

export interface ExchangeOrder {
  symbol: string;
  side: Side;
  price: Decimal;
  qty: Decimal;
  executedQty: Decimal;
  clientOrderId: string;
  orderId: number;
  status: OrderStatus;
  type: string;
}

export interface BookTicker {
  symbol: string;
  bestBid: Decimal;
  bestAsk: Decimal;
  ts: number;
}

export interface ExecutionReportEvent {
  symbol: string;
  side: Side;
  clientOrderId: string;
  orderId: number;
  status: OrderStatus;
  price: Decimal;
  qty: Decimal;
  lastExecutedQty: Decimal;
  lastExecutedPrice: Decimal;
  commission: Decimal;
  commissionAsset: string | null;
  isMaker: boolean;
  tradeTime: number;
}

export type MarketCb = (ticker: BookTicker) => void;
export type ExecutionCb = (event: ExecutionReportEvent) => void;

export interface Ticker24hr {
  symbol: string;
  bidPrice: Decimal;
  askPrice: Decimal;
  volume: Decimal;
  priceChangePercent: Decimal;
  tradeCount: Decimal;
}

export interface OrderbookLevel {
  price: Decimal;
  qty: Decimal;
}

export interface OrderbookDepth {
  bids: OrderbookLevel[];
  asks: OrderbookLevel[];
}

// --- Strategy abstraction ---
export interface Strategy {
  readonly id: string;
  readonly symbol: string;
  readonly exchange: string;
  onBookTicker(ticker: BookTicker): Promise<void>;
  onFill(event: ExecutionReportEvent, order: ExchangeOrder): Promise<void>;
  /** Notional (quote) currently used/requested by this strategy. */
  getActiveNotional(): Decimal;
  /** Cancel all orders owned by this strategy (kill switch / shutdown). */
  shutdown(): Promise<void>;
}

// --- Market data ---
export interface MarketSnapshot {
  exchange: string;
  symbol: string;
  bid: Decimal;
  ask: Decimal;
  mid: Decimal;
  spreadPct: Decimal;
  volume24h: Decimal;
  tradeCount24h: Decimal;
  volatility: Decimal;
  depthBidQuote: Decimal;
  depthAskQuote: Decimal;
  /** 24h price change, as a percentage (e.g. 2.5 = +2.5%). Used for pump-risk detection. */
  priceChangePercent24h: Decimal;
  ts: number;
}

// --- Opportunity / Safety / Ranking ---
export interface OpportunityScoreComponents {
  spreadScore: Decimal;
  volatilityScore: Decimal;
  volumeScore: Decimal;
  liquidityScore: Decimal;
  fillProbability: Decimal;
  feePenalty: Decimal;
  inventoryPenalty: Decimal;
}

export interface Opportunity {
  exchange: string;
  symbol: string;
  opportunityScore: Decimal;
  components: OpportunityScoreComponents;
}

export interface SafetyScoreComponents {
  liquidity: Decimal;
  depthStability: Decimal;
  volumeStability: Decimal;
  spreadAnomalyPenalty: Decimal;
  volatilityPenalty: Decimal;
  pumpRiskPenalty: Decimal;
}

export interface SafetyScore {
  exchange: string;
  symbol: string;
  score: Decimal;
  components: SafetyScoreComponents;
}

export interface RankedOpportunity {
  exchange: string;
  symbol: string;
  opportunityScore: Decimal;
  safetyScore: Decimal;
  finalScore: Decimal;
}

// --- Position lifecycle ---
export type PositionStatus = 'OPEN' | 'PARTIAL' | 'FILLED' | 'EXITING' | 'CLOSED';

export interface Position {
  id: number;
  exchange: string;
  symbol: string;
  side: Side;
  status: PositionStatus;
  entryClientOrderId: string;
  exitClientOrderId: string | null;
  entryPrice: Decimal | null;
  qty: Decimal;
  filledQty: Decimal;
  openedAt: number;
  closedAt: number | null;
  realizedPnl: Decimal | null;
  finalScoreAtEntry: Decimal;
}
