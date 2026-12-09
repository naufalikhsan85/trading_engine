---
name: binance-mm-conventions
description: Mandatory conventions for this Binance market-making bot codebase. Use whenever writing or reviewing code that touches prices, quantities, orders, or exchange calls.
---

# Binance MM Conventions

These rules are non-negotiable for this project. Apply them to every change.

1. **Never use `number` for price/qty/notional math.** Always use `decimal.js` (`Decimal`). Convert to string only at the API boundary (request params) and parse incoming strings into `Decimal` immediately.
2. **Always round to exchange filters before sending an order**: price → `tickSize`, quantity → `stepSize`, and verify `price * qty >= minNotional`. Use each adapter's `roundOrder()` (see `exchange-adapter-pattern`).
3. **Always use a maker/post-only order type** for entry/exit orders (`LIMIT_MAKER` on Binance; emulated post-only on exchanges without one). Never use plain `LIMIT` or `MARKET` for strategy orders, except `ExecutionEngine.emergencyExit` on hard timeout / kill switch.
4. **Always set a deterministic client order id** on new orders so retries/reconciliation are idempotent. Derive it from `(symbol, side, level index, epoch bucket)` for grid orders (`makeClientOrderId`) or `(symbol, leg, openedAt)` for positions (`makePositionClientOrderId`) — never random per retry.
5. **Binance: testnet-first.** `USE_TESTNET` must default to `true`. Never hardcode mainnet URLs — always read base URLs from config. **Indodax has no testnet** — `INDODAX_DRY_RUN` must default to `true` and stay `true` until the AOH_IMPLEMENTATION_PLAN.md §6.1 QA checklist passes.
6. **Structured logging only** via `src/logger.ts` (pino). Log every order placement/cancel/fill with `clientOrderId`, `symbol`, `side`, `price`, `qty`.
7. **Graceful shutdown**: on `SIGTERM`/`SIGINT`, call `shutdown()` on every `GridEngine` and every `PositionManager` in the `PositionManagerPool` (each cancels its own open orders) before `ledger.close()`.
8. **No secrets in code or logs.** Read credentials only from env (`config.ts`). Never log private keys, API keys, or full env dumps.
9. **New strategies must implement `Strategy`** (`src/types.ts`) — see the `aoh-strategy-conventions` skill for the full contract and risk-manager integration requirements.
