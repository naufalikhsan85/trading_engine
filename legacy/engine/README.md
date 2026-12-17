# AOH — Adaptive Opportunity Hunter

An automated trading bot for **Binance Spot** and **Indodax**, with a built-in web portal for
monitoring and control. AOH continuously scans markets, scores opportunities, and
opens/manages/closes positions according to a rules-based strategy — with strict risk
controls and a full **paper-trading** mode that mirrors live trading 1:1 without risking real
funds.

---

## 1. What this project does (non-technical overview)

Think of AOH as a tireless analyst + trader that works 24/7:

1. **Scans** the market every ~15 seconds (BTC, ETH, SOL, BNB, XRP on Binance; BTC/ETH/SOL on
   Indodax, configurable).
2. **Scores** every coin on four things:
   - **Opportunity Score** — how attractive is this trade right now? (tight spread, good
     liquidity, healthy volatility, momentum, depth, fill probability)
   - **Safety Score** — how risky is this market? (penalizes thin books, pump-and-dump style
     momentum, extreme volatility)
   - **Confidence Score** — how fresh and consistent is the data behind the score?
   - **Final Score** — a weighted blend (50% Opportunity, 30% Safety, 20% Confidence), 0–100.
3. **Decides** whether to enter a trade: Final Score must clear a threshold, Safety Score must
   be ≥ 60, and Confidence must clear its own threshold. The better the score, the larger the
   position (25% / 50% / 70% of available trading capital).
4. **Manages** every open position with:
   - A hard **stop-loss** (-3%) and **take-profit** (+5%) that fire immediately.
   - A smarter "this opportunity has faded" exit, but only after a minimum holding period, and
     only if the score has dropped meaningfully (not just noise) — and only if the trade is
     actually profitable enough to cover real exchange fees (more on this below).
   - A 4-hour safety valve so a stale, going-nowhere position never permanently occupies a
     trading "slot".
5. **Tracks risk** continuously: daily/weekly/monthly stop-loss circuit breakers, exposure
   limits per coin and overall, and a max number of concurrently open positions. If any limit
   is breached, the bot **pauses itself** and notifies you on Telegram.
6. **Reports everything** on a web dashboard: current equity, open positions (with live P&L in
   real fiat terms), recent trades, risk status, exchange health, and full audit/event logs —
   all refreshing automatically every few seconds.

### Paper vs Live trading — completely separated

AOH has two modes, toggled from the portal:

- **PAPER** (default, safe): trades are simulated using real market prices, but no real money
  moves. Paper starts with a **virtual 10,000 USDT** balance. Its equity, positions, P&L,
  daily/monthly stats, and risk checks are entirely independent from live trading.
- **LIVE**: real orders are placed on the exchange (Binance Testnet by default, configurable to
  mainnet), using real account balances.

Every table in the database (positions, orders, fills, P&L, snapshots, etc.) is tagged
`PAPER` or `LIVE`, so the two never mix, never share a balance, and never trigger each other's
circuit breakers. The portal shows a **"Paper" / "Live"** badge everywhere so it's always clear
which mode you're looking at.

---

## 2. The trading strategy in detail

### 2.1 Feature scores (raw market signals → 0–100)

Computed from live order book + ticker data for each symbol:

| Score | What it measures | Notes |
|---|---|---|
| Spread Score | How tight the bid/ask spread is | Tighter = higher score (the bot only places **marketable/taker** orders, so a tight spread directly reduces cost) |
| Liquidity Score | 24h volume (60%) + order book depth (40%) | |
| Volatility Score | How close volatility is to an "ideal" level (~2%) | Peaks at the ideal; falls off if too dead or too wild |
| Momentum Score | Price direction vs. the previous snapshot | 50 = neutral, >50 = up, <50 = down |
| Depth Score | Order book depth + buy/sell balance | |
| Fill Probability | Likelihood a maker order would fill (tight spread + deep book) | Used as an input signal, not for execution pricing |

### 2.2 Composite scores

- **Opportunity Score** = `25% spread + 20% liquidity + 20% volatility + 15% momentum + 10% depth + 10% fill probability`
- **Safety Score** = average(liquidity, depth, volatility) − 0.5 × average(pump-risk, thin-liquidity, extreme-volatility)
- **Confidence Score** = `40% data-freshness + 30% volatility-stability + 30% signal-agreement`
- **Final Score** = `50% Opportunity + 30% Safety + 20% Confidence`

### 2.3 Entry rules

A position is opened only if **all** of:
- `Final Score ≥ minScore` (configurable, portal setting)
- `Safety Score ≥ 60`
- `Confidence Score ≥ minConfidence` (configurable)
- The symbol doesn't already have an open position **or** a pending buy order (prevents
  duplicate entries across scan cycles)
- Risk exposure limits allow a new position (see §3)

**Position sizing** (% of "active capital"):

| Final Score | Allocation |
|---|---|
| > 90 | 70% |
| 80 – 90 | 50% |
| 70 – 80 | 25% |
| < 70 | No trade |

Orders are placed **marketable** (crossing the spread): live order-book best ask/bid ± 0.2%
slippage buffer, so they fill promptly rather than resting unfilled. Quantities and prices are
rounded to each exchange's `LOT_SIZE` / `PRICE_FILTER` rules, and a minimum-notional check
prevents orders the exchange would reject.

### 2.4 Exit rules

Checked every cycle for every open position, in this order:

1. **Stop-loss**: mark price ≤ entry × (1 − 3%) → close immediately. Always wins, regardless
   of holding time or score.
2. **Take-profit**: mark price ≥ entry × (1 + 5%) → close immediately. Always wins.
3. **Minimum holding period** (60 seconds): score-based exits below don't apply until the
   position has been held this long — prevents reacting to single-cycle noise.
4. **Score-based exit (hysteresis)**: if the symbol's current Final Score has dropped below
   `minScore − 5` (a 5-point buffer, so the position doesn't whipsaw in and out right at the
   threshold)...
5. **...but only if it clears the fee/slippage "dead zone"**: the price move so far must be at
   least as large as the round-trip cost of the trade (fees + slippage, both legs — see §2.5).
   Otherwise closing now would realize a loss caused purely by costs, not by the market — so
   the bot holds.
6. **Stale-position fallback**: if a position has been stuck in that dead zone (score has
   faded, but price hasn't moved enough to exit cleanly) for **4 hours**, it's closed anyway —
   capital shouldn't sit idle in a dead trade forever.

A position with a pending exit order (`EXITING`) is skipped entirely on subsequent cycles —
no duplicate exit orders are ever placed.

### 2.5 Fees — modeled per exchange, per side (this matters a lot for "is this trade actually profitable?")

Every trade's realized P&L is gross P&L minus **real exchange costs**, verified against each
exchange's official fee schedule:

| Exchange | Market | BUY (entry) cost | SELL (exit) cost |
|---|---|---|---|
| Binance | USDT pairs, taker | 0.10% | 0.10% |
| Indodax | IDR pairs, taker (all-in: service fee + PPh tax + CFX fee) | 0.2111% | **0.4211%** |

Indodax's sell-side cost is roughly double the buy-side because of a 0.21% income tax (PPh,
per PMK 50/2025) applied only to sells. This asymmetry is applied directly to entry/exit
notional when computing realized P&L — not averaged out.

The **"dead zone"** threshold from §2.4 is `BUY cost + SELL cost + 2 × slippage buffer`:
- Binance: 0.6% round trip
- Indodax: ~1.03% round trip

### 2.6 Risk management & circuit breakers

Configurable via the portal (`/settings` → Risk):

- **Daily / weekly / monthly stop-loss** — if realized+unrealized P&L breaches the configured
  % loss for the period, the bot pauses itself (per mode — a paper-mode breach never pauses
  live trading and vice versa).
- **Max pair exposure** — cap on how much capital can be in a single symbol.
- **Max active exposure** — cap on total capital deployed at once (the rest stays in "reserve").
- **Max open positions** (default 3).
- **Consecutive loss tracking** — repeated losing trades count toward the kill switch.

When paused, the bot stops opening new positions (existing positions are still managed/closed
normally) until an operator reviews and clicks **Resume** in the portal (`/bot`).

---

## 3. Realtime data feeds

- **Market data**: live order books / tickers from Binance and Indodax APIs.
- **IDR/USDT FX rate**: fetched live from Indodax's public `usdt_idr` ticker every 5 minutes
  (with a static fallback if the request fails), used to value Indodax (IDR) positions in
  USDT terms for portfolio equity and cross-exchange comparisons.

---

## 4. The Portal (web UI)

Runs on Fastify + EJS, session-based login (`PORTAL_ADMIN_USER` / `PORTAL_ADMIN_PASSWORD`).
Pages refresh themselves automatically every ~5 seconds (no manual reload needed):

| Page | What it shows |
|---|---|
| `/dashboard` | Equity, today's P&L, open position count, **Recent Trades** with fiat value per trade |
| `/positions` | All currently open positions with live unrealized P&L |
| `/trades` | Closed positions + recent orders, each with notional value in the quote currency |
| `/portfolio` | Equity history / snapshots over time |
| `/scanner` | Latest market snapshots per symbol |
| `/opportunities` | Latest feature scores per symbol |
| `/` (rankings) | Latest Opportunity/Safety/Confidence/Final scores, ranked |
| `/settings` | Capital allocation, score thresholds |
| `/settings/risk` | Stop-loss %, exposure limits, max positions |
| `/bot` | Pause/Resume controls, current bot state |
| `/exchange-health` | Connectivity/latency checks per exchange |
| `/audit-logs` | Every position open/close, order placement, etc. |
| `/system-events` | Warnings/errors (e.g. reconciliation issues) |

Every page that shows positions/PnL/equity carries a **Paper** or **Live** badge and is scoped
to that mode only.

---

## 5. Architecture (technical overview)

- **Language/runtime**: TypeScript (strict, ESM/NodeNext), Node ≥ 22
- **Web framework**: Fastify + EJS templates
- **Database**: PostgreSQL via Drizzle ORM (migrations in `src/db/migrations`)
- **Decimals**: all money/price math uses `decimal.js` — never floating point
- **Logging**: pino (structured JSON)
- **Tests**: Vitest (`npm test`)

### Background engines (schedulers, all independently configurable via `.env`)

| Engine | Default interval | Responsibility |
|---|---|---|
| Scanner | 15s | Pull market data, write `market_snapshots` |
| Feature/Ranking | (on scan) | Compute feature scores → Opportunity/Safety/Confidence/Final → `rankings` |
| Risk | 10s | Evaluate circuit breakers, daily/monthly P&L, exposure |
| Execution | 10s | Entry/exit decisions, place orders |
| Order Tracking | 5s | Poll exchanges for fill status on live orders |
| Portfolio | 15s | Snapshot equity (paper virtual ledger / live exchange balances) |
| Health Check | 30s | Exchange connectivity/latency |
| Reconciliation | 60s | Compare local order/position state vs. exchange (LIVE only) |

### Directory layout

```
src/
├── app.ts                 # Wires everything together, starts Fastify + schedulers
├── config/                # Zod-validated environment config
├── db/                     # Drizzle schema, migrations, repositories
├── exchange/               # Binance & Indodax adapters (REST clients, order placement)
├── scanner/                 # Market data polling
├── feature/                 # Raw feature scores (spread, liquidity, volatility, ...)
├── ranking/                 # Opportunity/Safety/Confidence/Final scoring
├── risk/                    # Circuit breakers, exposure checks
├── execution/                # Entry/exit decision logic, order placement, position lifecycle
├── portfolio/                # Equity snapshots, currency conversion, FX rate service
├── health/                   # Exchange health checks + reconciliation
├── notifications/            # Telegram alerts
├── portal/                    # Web UI (controllers + EJS views)
└── shared/                     # Enums, utils, types shared across modules
```

---

## 6. Setup & running

```bash
# Install dependencies
npm install

# Configure environment
cp .env.example .env
# edit .env: DATABASE_URL, exchange API keys, PORTAL_ADMIN_PASSWORD, PORTAL_SESSION_SECRET, etc.

# Apply database migrations
npm run db:migrate

# Development (auto-reload)
npm run dev

# Production build + run
npm run build
npm start

# Tests / typecheck / lint
npm test
npm run typecheck
npm run lint
```

### Key environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PAPER_TRADING` | `true` | Initial trading mode (can be toggled later via `/settings`) |
| `PORTFOLIO_PAPER_STARTING_CAPITAL` | `10000` | Starting virtual USDT balance for paper mode |
| `BINANCE_USE_TESTNET` | `true` | Use Binance Spot **Testnet** instead of mainnet |
| `SCANNER_BINANCE_SYMBOLS` / `SCANNER_INDODAX_SYMBOLS` | a handful of majors | Symbols to scan |
| `*_INTERVAL_MS` | see table above | Scheduler cadence (lower = more "realtime", more API load) |
| `PORTFOLIO_IDR_PER_USDT` | `15800` | **Fallback only** — live rate is fetched from Indodax |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | empty | Optional trade/alert notifications |

⚠️ **Never commit a `.env` with real API keys or secrets.**

---

## 7. Operational notes

- **Switching paper ↔ live**: toggle "Paper Mode" in `/settings`. Each mode has its own
  positions, equity, and risk state — switching doesn't affect the other mode's data.
- **If the bot pauses itself** (circuit breaker or reconciliation failure), check
  `/system-events` and `/bot` for the reason, resolve the underlying issue, then click
  **Resume**.
- **Reconciliation** only checks LIVE positions against real exchange balances — paper
  positions are virtual and are never compared to real holdings.
- **Resetting all trading history**: truncate all tables except `settings` (which holds your
  configured thresholds/limits), then restart the app — `bot_state` and the first portfolio
  snapshot will recreate themselves automatically.
