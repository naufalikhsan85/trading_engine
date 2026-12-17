---
name: exchange-adapter-pattern
description: How to implement or extend an exchange adapter behind the Exchange interface, so the strategy/core layers stay exchange-agnostic. Use when adding a new exchange or modifying BinanceExchange.
---

# Exchange Adapter Pattern

`src/exchange/Exchange.ts` defines the `Exchange` interface. `strategy/*` and `core/*` depend ONLY on this interface — never import a concrete exchange SDK there.

To add or modify an adapter:

1. Implement every method of `Exchange`: `getBalances`, `getSymbolFilters`, `placeMakerOrder`, `cancelOrder`, `cancelAllOrders`, `getOpenOrders`, `getOrderbookDepth`, `getTickers24hr`, `roundOrder`, `subscribeMarket`, `subscribeUserData`, `onWsStatus`.
2. Do all unit conversion (string ↔ Decimal) and filter rounding (tickSize/stepSize/minNotional) inside the adapter — callers receive/send `Decimal` and domain types from `src/types.ts`, never raw SDK types.
3. Map exchange-specific errors (rate limits, rejected orders) to a small set of domain error types so `TieredRiskManager`/`OrderManager` can react generically.
4. **`onWsStatus(cb)` is mandatory even for adapters without native push streams.** If the exchange has no WS API, implement `subscribeMarket`/`subscribeUserData` via polling and call the registered callbacks with `false` after `N` consecutive poll failures (see `IndodaxExchange`'s `recordPollResult`/`consecutivePollFailures`/`INDODAX_POLL_FAILURE_THRESHOLD`). `TieredRiskManager.onWsStatus(false)` triggers the kill switch, so don't wire it to single transient errors.
5. New adapters go in `src/exchange/<Name>Exchange.ts`, are added to `aohExchanges` in `main.ts` when listed in the `EXCHANGES` env var (comma-separated), and must be added to `TieredRiskManager.getTotalEquityQuote()`'s per-exchange valuation logic (native quote asset, conversion rate to `EQUITY_BASE_CURRENCY`) — never via code edits to strategy files.
6. If the exchange has no post-only/`LIMIT_MAKER` order type, emulate it in `roundOrder()`: check the current book and back off one tick if the requested price would immediately cross (see `IndodaxExchange.roundOrder`).
7. If the exchange has no native idempotency key, still derive and pass a deterministic client order id (e.g. as `client_order_id` if the API echoes one back) and maintain a local `orderId <-> clientOrderId` map as a fallback for order tracking/cancellation/fill polling.
8. New exchanges that aren't the default Binance dry-run must get their own dry-run flag (e.g. `INDODAX_DRY_RUN`, default `true`) threaded through a dedicated `OrderManager` instance — never reuse `config.dryRun` for a different exchange.
