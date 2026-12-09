# AOH_MASTER_PLAN.md

## Adaptive Opportunity Hunter (AOH)

Version: 1.0

Status: MASTER SOURCE OF TRUTH

Author: Naufal

---

# 1. EXECUTIVE SUMMARY

Adaptive Opportunity Hunter (AOH) adalah sistem trading otomatis yang dirancang untuk mencari peluang trading terbaik secara dinamis pada Binance dan Indodax tanpa menggunakan arbitrase, leverage, futures, martingale, maupun AI prediction.

Tujuan utama sistem:

* Melindungi modal
* Menghasilkan return stabil
* Mengalahkan deposito
* Menghasilkan cashflow bulanan
* Meminimalkan drawdown
* Menghilangkan keputusan emosional

AOH bukan sistem yang harus selalu trading.

Jika tidak ada peluang yang layak maka sistem tidak melakukan transaksi.

Prinsip utama:

NO TRADE IS A VALID DECISION

---

# 2. PROJECT GOALS

## Primary Goals

* Menjaga modal
* Menghasilkan return konsisten
* Meminimalkan risiko
* Memiliki audit trail lengkap
* Menjadi mesin trading jangka panjang

## Secondary Goals

* Mengumpulkan data historis
* Membangun framework trading reusable
* Menjadi fondasi untuk strategi lain di masa depan

---

# 3. FINANCIAL TARGETS

## Initial Capital

Rp10.000.000 - Rp20.000.000

---

## Infrastructure

VPS

2 Core

4 GB RAM

50 GB SSD

---

## Monthly Cost

Rp200.000

---

## Return Targets

Minimum

2% per bulan

---

Target

3% - 5% per bulan

---

Excellent

5% - 8% per bulan

---

## Drawdown Limits

Daily

1%

---

Weekly

3%

---

Monthly

5%

---

# 4. NON GOALS

Sistem tidak dirancang untuk:

* Futures
* Leverage
* Margin
* Arbitrage
* Grid Trading
* Martingale
* HFT
* AI Prediction
* Machine Learning Prediction

---

# 5. CORE PHILOSOPHY

## Rule #1

Protect Capital First

---

## Rule #2

No Trade Is A Valid Decision

---

## Rule #3

Risk Before Profit

---

## Rule #4

Expected Net Profit Must Be Positive

---

## Rule #5

Scale Slowly

---

## Rule #6

Never Average Down

---

# 6. EXCHANGE SUPPORT

## V1

* Binance Spot
* Indodax Spot

---

## Future

* Tokocrypto
* Bybit Spot

---

# 7. TECHNOLOGY STACK

## Language

TypeScript

---

## Runtime

Node.js 22 LTS

---

## Web Framework

Fastify

---

## ORM

Drizzle ORM

---

## Validation

Zod

---

## Decimal Math

Decimal.js

---

## Logging

Pino

---

## Database

PostgreSQL 16

---

## Frontend

EJS

Bootstrap 5

HTMX

---

## Deployment

Docker

docker run

---

## Explicitly Excluded

No:

* React
* NextJS
* Redis
* Kafka
* Kubernetes
* Docker Compose
* Microservices

---

# 8. HIGH LEVEL ARCHITECTURE

Browser

↓

Portal

↓

Fastify

↓

Trading Engine

↓

Exchange Layer

↓

PostgreSQL

---

# 9. TRADING ENGINE

Trading Engine terdiri dari:

Scanner

↓

Feature Engine

↓

Opportunity Engine

↓

Safety Engine

↓

Confidence Engine

↓

Ranking Engine

↓

Risk Manager

↓

Capital Allocator

↓

Execution Engine

↓

Position Manager

↓

Portfolio Manager

---

# 10. SAFETY CORE

Komponen keselamatan sistem.

## Risk Manager

Mengontrol risiko.

---

## Circuit Breaker

Menghentikan trading saat kondisi abnormal.

---

## Exchange Health Monitor

Memantau kondisi exchange.

---

## Reconciliation Engine

Menyamakan state lokal dan exchange.

---

# 11. EXCHANGE LAYER

Tujuan:

Abstraksi seluruh exchange.

Interface:

Exchange

Implementations:

BinanceExchange

IndodaxExchange

---

Responsibilities:

* get balances
* get markets
* get orderbook
* place order
* cancel order
* get order status
* get trade history

---

# 12. MARKET SCANNER

Tujuan:

Mengumpulkan market data.

Interval:

5 detik

---

Data yang dikumpulkan:

* bid
* ask
* spread
* volume
* volatility
* trade count
* orderbook depth
* imbalance

---

Output:

Market Snapshot

---

# 13. FEATURE ENGINE

Mengubah data market menjadi sinyal.

---

Features:

Spread Score

Liquidity Score

Volatility Score

Momentum Score

Depth Score

Fill Probability

---

Output:

Feature Set

---

# 14. OPPORTUNITY ENGINE

Menghitung potensi profit.

Output:

Opportunity Score

Range:

0-100

---

# 15. SAFETY ENGINE

Menghitung tingkat keamanan market.

Output:

Safety Score

Range:

0-100

---

# 16. CONFIDENCE ENGINE

Mengukur keyakinan terhadap data.

Output:

Confidence Score

Range:

0-100

---

# 17. RANKING ENGINE

Formula:

Final Score

=

Opportunity × 50%

*

Safety × 30%

*

Confidence × 20%

---

Output:

Ranked Opportunities

---

# 18. TRADE DECISION ENGINE

Trade diperbolehkan jika:

Final Score >= 70

AND

Safety >= 60

AND

Confidence >= 60

---

Jika tidak:

NO TRADE

---

# 19. CAPITAL ALLOCATION

Default:

Active Capital

50%

Reserve Capital

50%

---

Contoh:

Modal

Rp10.000.000

---

Trading Capital

Rp5.000.000

---

Reserve Capital

Rp5.000.000

---

Position Size Rules

Score > 90

70% Active Capital

---

Score 80-90

50% Active Capital

---

Score 70-80

25% Active Capital

---

Score < 70

No Trade

---

# 20. EXECUTION ENGINE

Allowed:

* LIMIT
* LIMIT_MAKER

---

Avoid:

MARKET ORDER

---

Exception:

Emergency Exit

---

Responsibilities:

* place entry
* place exit
* manage order lifecycle
* track fills

---

# 21. POSITION MANAGER

Track:

* entry price
* exit price
* quantity
* pnl
* duration

---

States:

OPEN

PARTIAL

FILLED

EXITING

CLOSED

FAILED

---

# 22. PORTFOLIO MANAGER

Track:

* total equity
* active capital
* reserve capital
* exchange exposure
* realized pnl
* unrealized pnl

---

# 23. NEXT SECTIONS

Part 2 akan berisi:

* Trading Rules
* Risk Rules
* Circuit Breaker
* Reconciliation
* Database Design
* API Specification

Part 3 akan berisi:

* Tasks T001-T072
* Deployment
* Paper Trading
* Dry Live
* Go Live Checklist
* Claude Rules
* References

```
```
# AOH_MASTER_PLAN.md (PART 2)

## Adaptive Opportunity Hunter (AOH)

Version: 1.0

Status: MASTER SOURCE OF TRUTH

---

# 24. TRADING RULES

Dokumen ini menjadi aturan utama seluruh keputusan trading.

Jika terjadi konflik antara kode dan aturan ini:

TRADING_RULES menang.

---

# 25. MARKET ELIGIBILITY

Pair hanya dapat diperdagangkan jika memenuhi syarat berikut.

## Binance

Volume 24 Jam

```text
>= 10.000.000 USDT
```

---

## Indodax

Volume 24 Jam

```text
>= Rp500.000.000
```

---

## Spread Rule

Spread harus cukup besar untuk menutupi:

* fee
* slippage
* profit target minimum

Rule:

```text
Spread > (Maker Fee × 3)
```

Jika tidak:

Reject

---

## Liquidity Rule

Orderbook harus memenuhi minimum depth.

Jika orderbook terlalu tipis:

Reject

---

# 26. FEATURE SCORING

Semua score berada pada rentang:

```text
0 - 100
```

---

## Spread Score

Weight:

25%

Mengukur:

* relative spread
* healthy spread

---

## Liquidity Score

Weight:

20%

Mengukur:

* volume
* depth
* liquidity stability

---

## Volatility Score

Weight:

20%

Mengukur:

* ATR
* movement quality

Volatilitas terlalu rendah:

Score turun

Volatilitas terlalu tinggi:

Score turun

---

## Momentum Score

Weight:

15%

Mengukur:

* trend
* momentum strength

---

## Depth Score

Weight:

10%

Mengukur kualitas orderbook.

---

## Fill Probability

Weight:

10%

Mengukur kemungkinan order terisi.

---

# 27. OPPORTUNITY SCORE

Formula:

```text
Spread × 0.25

+

Liquidity × 0.20

+

Volatility × 0.20

+

Momentum × 0.15

+

Depth × 0.10

+

Fill Probability × 0.10
```

---

# 28. SAFETY SCORE

Positive Factors

* High Liquidity

* Stable Volume

* Deep Orderbook

* Mature Market

---

Negative Factors

* Pump Risk

* Thin Orderbook

* Abnormal Spread

* Extreme Volatility

---

Output:

0-100

---

# 29. CONFIDENCE SCORE

Factors:

* Data Freshness
* Signal Consistency
* Market Stability

Output:

0-100

---

# 30. FINAL SCORE

Formula:

```text
Opportunity × 0.50

+

Safety × 0.30

+

Confidence × 0.20
```

---

# 31. ENTRY RULES

Trade diperbolehkan jika:

```text
Final Score >= 70
```

AND

```text
Safety >= 60
```

AND

```text
Confidence >= 60
```

Jika salah satu gagal:

NO TRADE

---

# 32. EXPECTED NET PROFIT RULE

Trade hanya boleh dilakukan jika:

```text
Expected Profit

-

Fee

-

Slippage

>

0
```

Jika negatif:

Reject

---

# 33. POSITION SIZING

Final Score > 90

```text
70% Active Capital
```

---

Final Score 80-90

```text
50% Active Capital
```

---

Final Score 70-80

```text
25% Active Capital
```

---

Final Score < 70

No Trade

---

# 34. EXPOSURE RULES

Max Exposure Per Pair

```text
20%
```

---

Max Active Exposure

```text
50%
```

---

Max Open Positions

```text
3
```

---

# 35. EXIT RULES

Exit jika:

* Take Profit
* Risk Trigger
* Timeout
* Circuit Breaker

---

# 36. TAKE PROFIT

Dynamic

Target:

```text
0.4% - 1.0%
```

Bergantung:

* spread
* volatility
* liquidity

---

# 37. POSITION TIMEOUT

Soft Timeout

```text
4 Jam
```

---

Hard Timeout

```text
24 Jam
```

Hard timeout memerlukan review.

---

# 38. RISK MANAGEMENT

## Daily Stop Loss

```text
1%
```

---

## Weekly Stop Loss

```text
3%
```

---

## Monthly Stop Loss

```text
5%
```

---

# 39. CIRCUIT BREAKER

Trigger jika:

## 5 Losing Trades Berturut-turut

atau

## Daily Stop Loss Tercapai

atau

## Exchange Offline

atau

## Reconciliation Failure

---

Actions:

* Pause Trading
* Cancel New Orders
* Send Alert

---

# 40. EXCHANGE HEALTH MONITOR

States:

HEALTHY

DEGRADED

OFFLINE

---

HEALTHY

Trading Allowed

---

DEGRADED

Reduce Position Size

---

OFFLINE

No New Orders

---

# 41. RECONCILIATION ENGINE

Interval:

```text
60 Detik
```

Checks:

* balances
* positions
* orders

---

Jika mismatch:

Pause Trading

Send Telegram Alert

Require Manual Review

---

# 42. DATABASE DESIGN

## settings

Menyimpan konfigurasi sistem.

---

## balances

Snapshot saldo exchange.

---

## market_snapshots

Data market scanner.

Retention:

7 hari

---

## opportunities

Opportunity score.

Retention:

30 hari

---

## rankings

Ranking score.

Retention:

30 hari

---

## orders

Seluruh order.

Retention:

Permanent

---

## fills

Seluruh fill.

Retention:

Permanent

---

## positions

Seluruh posisi.

Retention:

Permanent

---

## portfolio_snapshots

Equity history.

Retention:

Permanent

---

## audit_logs

Audit trail.

Retention:

Permanent

---

## trade_journal

Alasan setiap trade.

Retention:

Permanent

---

## system_events

System events.

Retention:

Permanent

---

## alerts

Telegram alerts.

Retention:

Permanent

---

## reconciliation_logs

Reconciliation history.

Retention:

Permanent

---

## exchange_health

Exchange health history.

Retention:

Permanent

---

# 43. API SPECIFICATION

## Dashboard

GET

```http
/api/dashboard
```

---

## Portfolio

GET

```http
/api/portfolio
```

---

## Balances

GET

```http
/api/balances
```

---

## Opportunities

GET

```http
/api/opportunities
```

---

## Rankings

GET

```http
/api/rankings
```

---

## Positions

GET

```http
/api/positions
```

---

## Orders

GET

```http
/api/orders
```

---

## Trade History

GET

```http
/api/trades
```

---

## Settings

GET

```http
/api/settings
```

PUT

```http
/api/settings
```

---

## Risk Settings

GET

```http
/api/settings/risk
```

PUT

```http
/api/settings/risk
```

---

## Bot Controls

POST

```http
/api/bot/start
```

POST

```http
/api/bot/pause
```

POST

```http
/api/bot/stop
```

POST

```http
/api/bot/emergency-stop
```

---

## Bot Status

GET

```http
/api/bot/status
```

---

## Reconciliation

GET

```http
/api/reconciliation
```

POST

```http
/api/reconciliation/run
```

---

## Exchange Health

GET

```http
/api/exchange-health
```

---

## Audit Logs

GET

```http
/api/audit-logs
```

---

## Trade Journal

GET

```http
/api/trade-journal
```

---

# 44. PORTAL FEATURES

Dashboard

---

Portfolio

---

Opportunities

---

Positions

---

Trade History

---

Settings

---

Risk Settings

---

Bot Controls

---

Audit Logs

---

System Events

---

Exchange Health

---

# 45. NEXT SECTION

Part 3 akan berisi:

* Folder Structure
* Architecture Rules
* Claude Rules
* Development Tasks T001-T072
* Deployment
* Paper Trading
* Dry Live
* Go Live Checklist
* Production Roadmap
* References
* Definition of Success

```
```
# AOH_MASTER_PLAN.md (PART 3)

## Adaptive Opportunity Hunter (AOH)

Version: 1.0

Status: MASTER SOURCE OF TRUTH

---

# 46. PROJECT STRUCTURE

```text
aoh/

docs/

├── AOH_MASTER_PLAN.md

src/

├── app.ts

├── config/

├── exchange/
│   ├── Exchange.ts
│   ├── BinanceExchange.ts
│   └── IndodaxExchange.ts

├── scanner/
│   ├── ScannerService.ts
│   └── SnapshotService.ts

├── feature/
│   ├── SpreadScoreService.ts
│   ├── LiquidityScoreService.ts
│   ├── VolatilityScoreService.ts
│   ├── MomentumScoreService.ts
│   ├── DepthScoreService.ts
│   └── FillProbabilityService.ts

├── ranking/
│   ├── OpportunityEngine.ts
│   ├── SafetyEngine.ts
│   ├── ConfidenceEngine.ts
│   └── RankingEngine.ts

├── allocation/
│   └── CapitalAllocator.ts

├── execution/
│   └── ExecutionEngine.ts

├── position/
│   └── PositionManager.ts

├── portfolio/
│   └── PortfolioManager.ts

├── risk/
│   ├── RiskManager.ts
│   └── CircuitBreaker.ts

├── reconciliation/
│   └── ReconciliationEngine.ts

├── health/
│   └── ExchangeHealthMonitor.ts

├── notification/
│   └── TelegramService.ts

├── portal/

├── db/
│   ├── schema/
│   ├── migrations/
│   └── repositories/

├── shared/
│   ├── enums/
│   ├── types/
│   ├── constants/
│   ├── errors/
│   └── utils/
```

---

# 47. ARCHITECTURE RULES

## Layer Structure

```text
Controller
    ↓
Service
    ↓
Repository
    ↓
Database
```

---

Allowed

```text
Controller → Service
Service → Repository
Repository → Database
```

---

Forbidden

```text
Controller → Database
Controller → Repository
Repository → Service
```

---

# 48. TYPESCRIPT RULES

Mandatory:

```json
{
  "strict": true,
  "noImplicitAny": true,
  "strictNullChecks": true,
  "noUncheckedIndexedAccess": true,
  "exactOptionalPropertyTypes": true
}
```

---

Forbidden:

```typescript
any
```

---

Preferred:

```typescript
unknown
```

or explicit typing.

---

# 49. DECIMAL RULES

Never use:

```typescript
number
```

for:

* money
* quantity
* pnl
* fees

---

Use:

```typescript
decimal.js
```

for:

* balances
* prices
* quantity
* pnl

---

# 50. LOGGING RULES

All critical actions must be logged.

Examples:

Order Created

Order Filled

Order Cancelled

Position Opened

Position Closed

Risk Triggered

Circuit Breaker Triggered

Exchange Offline

Reconciliation Failed

---

# 51. ERROR HANDLING RULES

Recoverable Error

↓

Retry

↓

Log

↓

Continue

---

Critical Error

↓

Alert

↓

Pause Trading

↓

Manual Review

---

# 52. CLAUDE ENGINEERING RULES

Claude must:

* read architecture first
* follow repository pattern
* use strict typing
* add tests
* avoid unnecessary abstraction
* avoid premature optimization

---

Claude must not:

* introduce microservices
* introduce redis
* introduce kafka
* introduce kubernetes
* introduce react
* introduce nextjs

without explicit approval.

---

# 53. DEVELOPMENT ROADMAP

Phase 0

Project Bootstrap

---

Phase 1

Database

---

Phase 2

Portal Foundation

---

Phase 3

Binance Integration

---

Phase 4

Indodax Integration

---

Phase 5

Scanner

---

Phase 6

Feature Engine

---

Phase 7

Ranking Engine

---

Phase 8

Portfolio Manager

---

Phase 9

Risk Manager

---

Phase 10

Execution Engine

---

Phase 11

Health & Reconciliation

---

Phase 12

Notifications

---

Phase 13

Paper Trading

---

Phase 14

Live Trading

---

Phase 15

Production Hardening

---

# 54. TASK SUMMARY

## Bootstrap

T001-T005

---

## Database

T006-T012

---

## Portal

T013-T016

---

## Binance

T017-T022

---

## Indodax

T023-T028

---

## Scanner

T029-T032

---

## Feature Engine

T033-T038

---

## Ranking

T039-T043

---

## Portfolio

T044-T046

---

## Risk

T047-T051

---

## Execution

T052-T055

---

## Health

T056-T059

---

## Notifications

T060-T062

---

## Paper Trading

T063-T065

---

## Live Trading

T066-T068

---

## Hardening

T069-T072

---

# 55. DEVELOPMENT ENVIRONMENT

Development:

Laptop

Acer Nitro AN515-45

---

Build:

Docker

---

Database:

PostgreSQL

---

# 56. DEPLOYMENT ARCHITECTURE

```text
Browser
    │
    ▼
AOH Container
    │
    ▼
PostgreSQL Container
```

---

# 57. DOCKER DEPLOYMENT

## PostgreSQL

```bash
docker run -d \
  --name aoh-postgres \
  -e POSTGRES_DB=aoh \
  -e POSTGRES_USER=aoh \
  -e POSTGRES_PASSWORD=secret \
  -p 5432:5432 \
  -v aoh_postgres:/var/lib/postgresql/data \
  postgres:16
```

---

## AOH

```bash
docker build -t aoh .

docker run -d \
  --name aoh \
  --restart unless-stopped \
  -p 3000:3000 \
  --env-file .env \
  aoh
```

---

# 58. PAPER TRADING PLAN

Duration:

7 Days

---

Goals:

* validate scanner
* validate ranking
* validate risk manager
* validate reconciliation

---

Pass Criteria:

* no critical bugs
* no state corruption
* no reconciliation failures

---

# 59. DRY LIVE PLAN

Capital:

Rp500.000

---

Allocation:

Binance

Rp250.000

---

Indodax

Rp250.000

---

Duration:

7 Days

---

Pass Criteria:

* real order success
* real fill success
* pnl tracking correct
* balance tracking correct

---

# 60. SMALL LIVE PLAN

Capital:

Rp2.000.000

Duration:

30 Days

---

Goals:

Profit Positive

Drawdown < 5%

---

# 61. MEDIUM LIVE PLAN

Capital:

Rp5.000.000

Duration:

30 Days

---

Goals:

2% - 3% Return

---

# 62. FULL LIVE PLAN

Capital:

Rp10.000.000 - Rp20.000.000

---

Goals:

3% - 5% Return

Drawdown < 5%

---

# 63. GO / NO GO CHECKLIST

Before Real Money

All Must Be TRUE

□ Binance Integration Stable

□ Indodax Integration Stable

□ Scanner Stable

□ Ranking Stable

□ Risk Manager Active

□ Circuit Breaker Active

□ Reconciliation Active

□ Health Monitor Active

□ Telegram Alerts Active

□ Paper Trading Passed

□ Dry Live Passed

□ No Critical Bugs

---

If any FALSE

NO GO

---

# 64. CAPITAL SCALING RULES

Never scale directly.

Required Path:

Paper

↓

500K

↓

2M

↓

5M

↓

10M

↓

20M

---

# 65. INCIDENT RESPONSE PLAN

If Exchange Offline

↓

Pause Trading

↓

Send Alert

↓

Wait Recovery

---

If Reconciliation Failed

↓

Pause Trading

↓

Manual Review

---

If Daily Stop Loss Hit

↓

Pause Trading

↓

Review Next Day

---

If Monthly Stop Loss Hit

↓

Kill Switch

↓

Manual Review

---

# 66. SUCCESS METRICS

Technical

* uptime > 99%
* reconciliation success > 99%
* no position mismatch
* no order corruption

---

Financial

* return > deposito
* profit > VPS cost
* drawdown < 5%

---

Operational

* stable 90 days
* recoverable after restart
* fully auditable

---

# 67. REFERENCES

## Exchange APIs

Binance Spot API

https://developers.binance.com/docs/binance-spot-api-docs

---

Binance Websocket

https://developers.binance.com/docs/binance-spot-api-docs/web-socket-streams

---

Binance User Data Stream

https://developers.binance.com/docs/binance-spot-api-docs/user-data-stream

---

Indodax API

https://github.com/btcid/indodax-official-api-docs

---

# Trading Books

Ernest Chan

* Algorithmic Trading
* Quantitative Trading

---

Robert Carver

* Systematic Trading

---

Van K. Tharp

* Trade Your Way To Financial Freedom

---

Ralph Vince

* Risk of Ruin
* Position Sizing

---

# Engineering References

Fastify

https://fastify.dev

---

TypeScript

https://www.typescriptlang.org/docs/

---

PostgreSQL

https://www.postgresql.org/docs/

---

Drizzle ORM

https://orm.drizzle.team

---

Zod

https://zod.dev

---

Martin Fowler

Circuit Breaker Pattern

https://martinfowler.com/bliki/CircuitBreaker.html

---

CQRS

https://martinfowler.com/bliki/CQRS.html

---

# 68. FUTURE ROADMAP (V2)

Potential Additions:

* Multi Strategy
* Backtesting Engine
* Multi Exchange
* Strategy Marketplace
* Advanced Analytics

---

Explicitly Not Planned:

* Martingale
* Leverage
* Futures
* Prediction AI

---

# 69. FINAL PROJECT OBJECTIVE

Adaptive Opportunity Hunter exists to:

Protect Capital

Generate Consistent Returns

Operate Safely

Scale Gradually

Remain Simple

---

# 70. FINAL MOTTO

"Survive First.

Profit Second.

Scale Last."

END OF DOCUMENT

```
```
