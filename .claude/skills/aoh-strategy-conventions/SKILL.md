---
name: aoh-strategy-conventions
description: Conventions for AOH (Adaptive Opportunity Hunter) strategies, position lifecycle, and TieredRiskManager integration. Use when adding/modifying a strategy (GridEngine-like or PositionManager-like), or touching exposure/risk checks.
---

# AOH Strategy Conventions

AOH (see `plan_file/AOH_IMPLEMENTATION_PLAN.md`) runs multiple strategies across multiple
exchanges under one portfolio-wide risk manager. Every strategy must fit this contract.

1. **Every strategy implements `Strategy`** (`src/types.ts`):
   `readonly id: string`, `readonly symbol: string`, `readonly exchange: string`,
   `onBookTicker(ticker)`, `onFill(event, order)`, `getActiveNotional(): Decimal`,
   `shutdown(): Promise<void>`. `id` must be stable and unique per strategy instance
   (e.g. `'grid'` for the singleton grid per symbol, `` `position:${exchange}:${symbol}:${openedAt}` ``
   for `PositionManager`) — it is the key used for exposure registration.

2. **All exposure must go through `TieredRiskManager`**:
   - Before placing an order that increases inventory/exposure, call
     `riskManager.canPlaceOrder(strategyId, symbol, midPrice, orderNotional)` (existing
     strategies) or `riskManager.canOpenPosition(symbol, notional)` (new positions from
     `CapitalAllocator`, before a `PositionManager` exists yet).
   - Periodically (the `riskCycle` interval in `main.ts`, every `RECONCILIATION_INTERVAL_MS`)
     call `riskManager.registerExposure(strategy.id, strategy.symbol, strategy.getActiveNotional())`
     for every live `GridEngine` and every `PositionManager` in the pool.
   - When a position closes, call `riskManager.unregisterExposure(strategyId, symbol)` —
     `PositionManagerPool.disposeClosed()` already does this; don't duplicate it elsewhere.
   - Never bypass these checks with a direct `orderManager.placeOrder()` call from strategy
     code for anything that changes net exposure.

3. **Kill switch / `isTradingDisabled()`**:
   - Strategies that place new orders on a tick (e.g. `GridEngine.refreshGrid`) must check
     `riskManager.isTradingDisabled()` (or rely on `canPlaceOrder`/`canOpenPosition` returning
     `false`, which already check it) and skip placing new orders — but must NOT skip
     `onFill` handling, `checkTimeout`, or `shutdown`.
   - `main.ts` subscribes to `riskManager.onKillSwitch(...)` once, globally. Don't add
     per-strategy kill-switch subscriptions — call `shutdown()` / `requestExit('kill_switch')`
     from the global handler instead.

4. **Position lifecycle** (`PositionManager`, spot long-only): `OPEN -> (PARTIAL) -> FILLED
   -> EXITING -> CLOSED`. `requestExit(reason)` is the only external trigger to unwind a
   position early (called by `CapitalAllocator` when a pair drops out of the top-N or below
   `EXIT_SCORE_THRESHOLD`, and by the kill-switch handler in `main.ts`). `checkTimeout(now)`
   enforces `POSITION_TIMEOUT_SOFT_MS` (log only) and `POSITION_TIMEOUT_HARD_MS`
   (cancel-and-close or `forceExit` via `ExecutionEngine.emergencyExit`).

5. **Multi-exchange dispatch**: `PositionManagerPool` and `CapitalAllocator` are keyed by
   `` `${exchange}:${symbol}` `` (`opportunityKey()` from `rankingEngine.ts` — reuse it, don't
   reformat the key inline). A new exchange needs its own entries in the `orderManagers` and
   `executionEngines` maps built in `main.ts` before `PositionManagerPool` can open positions
   on it.

6. **New strategy types** (beyond grid/position): add them to the `grids`-equivalent map in
   `main.ts`, register their `onFill`/`onBookTicker` the same way, and include them in the
   `riskCycle` exposure-registration loop and in the kill-switch shutdown loop.
