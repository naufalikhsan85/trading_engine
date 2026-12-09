# @algo/data-collector

Plugin 1. Reads public market data from Binance (WebSocket + REST) and Indodax (REST polling) and stores it in Postgres (`md_*` tables). It does nothing else: no features, no signals, no orders, no API keys. It imports only `@algo/contracts`.

## Run

```
npm install                                   # at workspace root
cp packages/data-collector/.env.example packages/data-collector/.env   # set DATABASE_URL
npm run collector:migrate                     # applies packages/data-collector/drizzle/*.sql
npm run build && npm run collector:start
npm run smoke -w @algo/data-collector         # live check of public endpoints, no DB needed
```

## What it collects

| Data | Binance | Indodax |
| --- | --- | --- |
| Symbols and filters | `exchangeInfo`, hourly | `pairs` + `price_increments`, hourly |
| 24h ticker (sampled per symbol) | `!ticker_1d@arr`, all pairs | `ticker_all` every 5s, all pairs |
| 1m candles | live `kline_1m`, closed bars only | `history_v2`, focus pairs |
| Other candles (5m, 15m, 1h, 4h, 1d) | REST sweep when a bar closes | `history_v2`: focus pairs all intervals, other pairs 1h and 1d |
| Trades | `aggTrade`, focus pairs | `trades`, focus pairs, dedup by `tid` |
| Order book (top 20 + spread bps + imbalance) | `depth20@1000ms`, focus pairs | `depth`, focus pairs |

Pairs: `MARKETDATA_*_SYMBOLS=ALL` plus `MARKETDATA_*_QUOTES`, or an explicit list. `MARKETDATA_FOCUS_SYMBOLS` selects the pairs that get the expensive streams.

## Venues and USDT/IDR

Binance USDT pairs are the data venue, Indodax IDR pairs the execution venue. `crossVenuePairs` (in `@algo/contracts`) matches assets listed on both; `MARKETDATA_FOCUS_SYMBOLS=BASE:BTC` or `MARKETDATA_FOCUS_OVERLAP=true` focuses on them.

`md_fx_rates` holds two kinds of rate: `indodax:usdt_idr` (mid of bid/ask, what you can actually trade at, from `ticker_all`) and `forex:frankfurter` / `forex:er-api` (USD/IDR reference, daily feeds, no key, treats USDT as USD). In a live check the two differed by 0.06%. Use the Indodax rate for conversions you will execute and the forex rate as a sanity check.

## Backfill

`MARKETDATA_BACKFILL=1h:90,4h:180,1d:730` fetches history per interval on start, largest interval first, resuming from the newest stored bar. Indodax limits: no 5m, and `history_v2` returned only about 649 hourly bars (since 2026-11-12) for BTCIDR however wide the range, so ask for what you need and check what came back.

## Do API keys raise the limits?

Not for market data. Binance's docs state its limits are per IP, not per API key, and public data needs no key. Indodax's docs do not say a key changes any limit; its newer public API (`api.indodax.com/api/v2`) documents 300 requests/min (the legacy `/api/*` we use documents 180) and batch `ticker/bookTicker` for all pairs. Keys matter for orders (executor stage), not for this plugin.

## Limits it respects

- Binance REST: token bucket of `BINANCE_WEIGHT_BUDGET_PER_MIN` (default 3000 of the 6000 weight/min). 429 pauses all requests (honours `Retry-After`); 418 pauses for the ban period and is never retried.
- Binance WS: streams in the URL (no control messages, 5 msg/s limit), at most 150 streams per connection, connection opens staggered, rotation at 23h, reconnect with exponential backoff and jitter, gap repair via REST after reconnect.
- Indodax: one shared bucket of `INDODAX_REQ_BUDGET_PER_MIN` (default 150 of 180/min). When the budget is tight, jobs run late rather than exceeding it, so the number of focus pairs is bounded by the API, not by this code.

## Known gaps

- Binance sends `serverShutdown` about 10 minutes before it drops a connection; we close and reconnect immediately instead of overlapping a new connection first. The 1m gap-fill sweep repairs the few seconds this can lose.
- The 24h rotation is covered by unit tests with a fake socket and a short rotate interval, not by a real 24h soak.

## Known quirks

- Indodax timestamps arrive in seconds although the docs say ms; `toMs` normalises (checked by `smoke`).
- Indodax naming: `btc_idr` (stored), `btcidr` (REST id), `BTCIDR` (history symbol).
- Indodax has no 5m candle; `5m` is skipped there.
- Indodax `changePct` is null (the API does not give it in `ticker_all`).
- Indodax market-data WebSocket is not used: docs list two hosts and a static token, and do not say whether book messages are snapshots or deltas.
- Default hosts are Binance's market-data-only hosts (`data-api.binance.vision`, `data-stream.binance.vision`). Override `BINANCE_REST_URL` / `BINANCE_WS_URL` to use the main hosts.

## Health

`HEALTH_PORT=<port>` serves JSON on 127.0.0.1: per-source message age, reconnects, errors, rows written and dropped. It is also logged every minute. Staleness is only reported; reacting to it is the executor's job.

## Retention

Tickers, trades and book snapshots older than `MARKETDATA_RETENTION_DAYS` (default 7) are deleted hourly. Candles are kept.
