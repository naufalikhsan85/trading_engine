---
name: ml-data-schema
description: Schema and required features for the ML dataset tables (orders, fills, cycles, market_snapshots, scanner_scores, ml_dataset). Use when adding new strategy features or events that should be recorded for later ML training.
---

# ML Data Schema

Schema lives in `sql/init.sql`. Every new strategy feature or decision point must keep this dataset useful for offline training (see BINANCE_PLAN.md §10/§11).

Tables:
- `orders` — clientOrderId, symbol, side, price, qty, type, status, ts_created, ts_updated
- `fills` — orderId, symbol, side, price, qty, commission, commissionAsset, isMaker, ts
- `cycles` — entry_fill, exit_fill, gross_pnl, net_pnl, holding_time_ms, symbol
- `market_snapshots` — exchange, symbol, best_bid, best_ask, spread, mid, vol_24h, ts
- `scanner_scores` — symbol, score, comp_volume, comp_spread, comp_volatility, rank, ts
- `opportunities` — exchange, symbol, opportunity_score, safety_score, final_score, ts (AOH ranking history; written from `runOpportunityCycle` in `main.ts`)
- `positions` — exchange, symbol, strategy, side, status, entry/exit client_order_id, qty, filled_qty, entry_price, realized_pnl, final_score_at_entry, opened_at, closed_at (AOH `PositionManager` lifecycle)
- `daily_pnl` / `monthly_pnl` — date/month, start_equity, end_equity, realized_pnl, max_drawdown_pct (written by `TieredRiskManager.checkPeriodStopLoss`)
- `system_events` — type, severity, message, ts (kill switch triggers, stoplosses — written via `ledger.recordSystemEvent`)
- `ml_dataset` — feature columns below + labels per event

Required `ml_dataset` features (record context, not just price):
`spread_at_quote`, `volatility_5m/15m/60m`, `volume_recent`, `orderbook_imbalance`, `time_to_fill_ms`, `did_fill` (label), `inventory_at_event`, `holding_time_ms`, `net_pnl_cycle` (label), `trend_slope_short`.

Rules:
1. Any new order/cancel/fill event must be written via `src/core/ledger.ts` — do not insert from strategy code directly.
2. New features added to `gridEngine`/`riskManager` must add a corresponding column to `ml_dataset` (migration in `sql/init.sql` + ledger write), not a side-channel log.
3. Keep `market_snapshots` writes throttled (e.g. every few seconds), not per tick — avoid unbounded table growth on a small VPS.
