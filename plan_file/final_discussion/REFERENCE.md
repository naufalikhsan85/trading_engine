1. Exchange API
Binance Spot API
https://developers.binance.com/docs/binance-spot-api-docs

Digunakan untuk:

account balance
market data
order placement
websocket
Binance Websocket
https://developers.binance.com/docs/binance-spot-api-docs/web-socket-streams

Digunakan untuk:

ticker stream
orderbook stream
trade stream
Binance User Data Stream
https://developers.binance.com/docs/binance-spot-api-docs/user-data-stream

Digunakan untuk:

order updates
balance updates
fills
Indodax API
https://github.com/btcid/indodax-official-api-docs

Digunakan untuk:

ticker
depth
trade
order
2. Trading Architecture
Event Driven Trading System
https://martinfowler.com/articles/201701-event-driven.html

Referensi arsitektur event-driven.

CQRS Pattern
https://martinfowler.com/bliki/CQRS.html

Digunakan jika nanti sistem berkembang.

3. Risk Management
Position Sizing
Van K. Tharp
Trade Your Way To Financial Freedom

Konsep:

position sizing
risk per trade
expectancy
Risk of Ruin
Ralph Vince

Konsep:

survivability
capital preservation
4. Trading System Design
Ernest Chan

Buku:

Algorithmic Trading
Quantitative Trading

Konsep:

strategy validation
paper trading
deployment
Robert Carver

Buku:

Systematic Trading

Konsep:

diversification
systematic execution
risk budgeting
5. Crypto Market Microstructure
Binance Market Structure
maker
taker
orderbook depth
spread

Pelajari:

liquidity
slippage
fill probability
6. PostgreSQL
PostgreSQL Documentation
https://www.postgresql.org/docs/

Fokus:

indexes
partitioning
vacuum
query optimization
7. Fastify
Fastify Docs
https://fastify.dev

Fokus:

routing
plugins
hooks
validation
8. TypeScript
TypeScript Handbook
https://www.typescriptlang.org/docs/

Fokus:

strict mode
interfaces
generics
type safety
9. Operational Safety
Circuit Breaker Pattern
https://martinfowler.com/bliki/CircuitBreaker.html

Digunakan untuk:

exchange outage
API degradation
repeated failures
Health Check Pattern
https://microservices.io/patterns/observability/health-check-api.html

Digunakan untuk:

Exchange Health Monitor
10. Audit & Reconciliation

Referensi yang perlu dipelajari:

exchange reconciliation
ledger consistency
double-entry accounting

Karena:

Sebagian besar bot gagal bukan karena strategi, tetapi karena state mismatch.

Recommended Reading Order
Binance Spot API
Indodax API
Fastify Docs
PostgreSQL Docs
Ernest Chan - Algorithmic Trading
Robert Carver - Systematic Trading
Van Tharp - Position Sizing
Circuit Breaker Pattern
Reconciliation Design