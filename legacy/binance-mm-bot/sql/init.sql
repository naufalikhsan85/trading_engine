-- Binance MM bot schema (see BINANCE_PLAN.md §10)

CREATE TABLE IF NOT EXISTS orders (
    client_order_id   TEXT PRIMARY KEY,
    order_id          BIGINT,
    symbol            TEXT NOT NULL,
    side              TEXT NOT NULL,
    price             NUMERIC NOT NULL,
    qty               NUMERIC NOT NULL,
    type              TEXT NOT NULL,
    status            TEXT NOT NULL,
    ts_created        TIMESTAMPTZ NOT NULL DEFAULT now(),
    ts_updated        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS fills (
    id                BIGSERIAL PRIMARY KEY,
    order_id          BIGINT NOT NULL,
    client_order_id   TEXT NOT NULL REFERENCES orders(client_order_id),
    symbol            TEXT NOT NULL,
    side              TEXT NOT NULL,
    price             NUMERIC NOT NULL,
    qty               NUMERIC NOT NULL,
    commission        NUMERIC NOT NULL DEFAULT 0,
    commission_asset  TEXT,
    is_maker          BOOLEAN NOT NULL DEFAULT true,
    ts                TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fills_symbol_ts ON fills (symbol, ts);

CREATE TABLE IF NOT EXISTS cycles (
    id                BIGSERIAL PRIMARY KEY,
    symbol            TEXT NOT NULL,
    entry_fill_id     BIGINT REFERENCES fills(id),
    exit_fill_id      BIGINT REFERENCES fills(id),
    gross_pnl         NUMERIC,
    net_pnl           NUMERIC,
    holding_time_ms   BIGINT,
    ts_closed         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cycles_symbol_ts ON cycles (symbol, ts_closed);

CREATE TABLE IF NOT EXISTS market_snapshots (
    id                BIGSERIAL PRIMARY KEY,
    symbol            TEXT NOT NULL,
    best_bid          NUMERIC NOT NULL,
    best_ask          NUMERIC NOT NULL,
    spread            NUMERIC NOT NULL,
    mid               NUMERIC NOT NULL,
    vol_24h           NUMERIC,
    ts                TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_market_snapshots_symbol_ts ON market_snapshots (symbol, ts);

CREATE TABLE IF NOT EXISTS scanner_scores (
    id                BIGSERIAL PRIMARY KEY,
    symbol            TEXT NOT NULL,
    score             NUMERIC NOT NULL,
    comp_volume       NUMERIC,
    comp_spread       NUMERIC,
    comp_volatility   NUMERIC,
    rank              INTEGER,
    ts                TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_scanner_scores_ts ON scanner_scores (ts);

CREATE TABLE IF NOT EXISTS ml_dataset (
    id                    BIGSERIAL PRIMARY KEY,
    symbol                TEXT NOT NULL,
    client_order_id       TEXT,
    spread_at_quote       NUMERIC,
    volatility_5m         NUMERIC,
    volatility_15m        NUMERIC,
    volatility_60m        NUMERIC,
    volume_recent         NUMERIC,
    orderbook_imbalance   NUMERIC,
    time_to_fill_ms       BIGINT,
    did_fill              BOOLEAN,
    inventory_at_event    NUMERIC,
    holding_time_ms       BIGINT,
    net_pnl_cycle         NUMERIC,
    trend_slope_short     NUMERIC,
    ts                    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ml_dataset_symbol_ts ON ml_dataset (symbol, ts);

-- AOH (Adaptive Opportunity Hunter) additions — see AOH_IMPLEMENTATION_PLAN.md §4.10

-- extend market_snapshots (nullable / defaulted, backward-compatible)
ALTER TABLE market_snapshots ADD COLUMN IF NOT EXISTS trade_count_24h NUMERIC;
ALTER TABLE market_snapshots ADD COLUMN IF NOT EXISTS volatility NUMERIC;
ALTER TABLE market_snapshots ADD COLUMN IF NOT EXISTS depth_bid_quote NUMERIC;
ALTER TABLE market_snapshots ADD COLUMN IF NOT EXISTS depth_ask_quote NUMERIC;
ALTER TABLE market_snapshots ADD COLUMN IF NOT EXISTS exchange TEXT NOT NULL DEFAULT 'binance';

-- opportunities: snapshot ranking tiap scan cycle
CREATE TABLE IF NOT EXISTS opportunities (
    id                BIGSERIAL PRIMARY KEY,
    exchange          TEXT NOT NULL,
    symbol            TEXT NOT NULL,
    opportunity_score NUMERIC NOT NULL,
    safety_score      NUMERIC NOT NULL,
    final_score       NUMERIC NOT NULL,
    components        JSONB,
    ts                TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_opportunities_ts ON opportunities (ts);
CREATE INDEX IF NOT EXISTS idx_opportunities_symbol_ts ON opportunities (symbol, ts);

-- positions: lifecycle tiap opportunity yang dieksekusi
CREATE TABLE IF NOT EXISTS positions (
    id                    BIGSERIAL PRIMARY KEY,
    exchange              TEXT NOT NULL,
    symbol                TEXT NOT NULL,
    strategy              TEXT NOT NULL,           -- 'grid' | 'opportunity'
    side                  TEXT NOT NULL,
    status                TEXT NOT NULL,           -- OPEN/PARTIAL/FILLED/EXITING/CLOSED
    entry_client_order_id TEXT,
    exit_client_order_id  TEXT,
    entry_price           NUMERIC,
    qty                   NUMERIC NOT NULL,
    filled_qty            NUMERIC NOT NULL DEFAULT 0,
    final_score_at_entry  NUMERIC,
    realized_pnl          NUMERIC,
    opened_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_at             TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_positions_status ON positions (status);
CREATE INDEX IF NOT EXISTS idx_positions_symbol ON positions (symbol);

-- daily_pnl / monthly_pnl: untuk tiered stop-loss & reporting
CREATE TABLE IF NOT EXISTS daily_pnl (
    date              DATE PRIMARY KEY,
    start_equity      NUMERIC NOT NULL,
    end_equity        NUMERIC,
    realized_pnl      NUMERIC NOT NULL DEFAULT 0,
    max_drawdown_pct  NUMERIC
);

CREATE TABLE IF NOT EXISTS monthly_pnl (
    month             DATE PRIMARY KEY,    -- first day of month
    start_equity      NUMERIC NOT NULL,
    end_equity        NUMERIC,
    realized_pnl      NUMERIC NOT NULL DEFAULT 0,
    max_drawdown_pct  NUMERIC
);

-- system_events: kill switch & operational events
CREATE TABLE IF NOT EXISTS system_events (
    id        BIGSERIAL PRIMARY KEY,
    type      TEXT NOT NULL,   -- drawdown | ws_down | balance_mismatch | db_failure | reconciliation_failure | period_stoploss
    severity  TEXT NOT NULL,   -- info | warning | critical
    message   TEXT,
    ts        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_system_events_ts ON system_events (ts);
