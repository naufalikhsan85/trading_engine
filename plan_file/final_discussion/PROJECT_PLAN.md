# Adaptive Opportunity Hunter (AOH)
## Final Production Blueprint v1.0

Author: Naufal
Status: Design Final
Goal: Build -> Validate -> Small Capital Live -> Scale

---

# PROJECT VISION

Adaptive Opportunity Hunter (AOH) adalah sistem trading otomatis yang mencari peluang terbaik secara dinamis pada Binance dan Indodax.

Bot tidak:

- melakukan arbitrase
- menggunakan leverage
- menggunakan futures
- menggunakan martingale
- menggunakan AI prediction

Bot hanya:

- mencari peluang
- menghitung risiko
- mengalokasikan modal
- melakukan trading jika peluang layak
- diam jika tidak ada peluang

Prinsip utama:

NO TRADE IS A VALID DECISION

---

# PRIMARY GOAL

Menghasilkan return yang stabil dan konsisten.

Target:

- lebih baik dari deposito
- drawdown kecil
- survive jangka panjang

---

# FINANCIAL TARGET

## Initial Capital

10 juta - 20 juta

## Infrastructure

VPS

2 Core
4 GB RAM
50 GB SSD

## Monthly Cost

200 ribu

---

# TARGET RETURN

Phase 1

0% - 2%

Phase 2

2% - 4%

Phase 3

3% - 6%

Phase 4

5%+

---

# MAXIMUM DRAWDOWN

Daily

1%

Weekly

3%

Monthly

5%

---

# NON GOALS

Tidak akan ada:

- AI Prediction
- ML Prediction
- Martingale
- Futures
- Leverage
- Grid Trading
- HFT
- Arbitrage

---

# SYSTEM ARCHITECTURE

Browser
    │
    ▼
Portal
    │
    ▼
Fastify Server
    │
    ▼
Trading Core
    │
    ├─ Scanner
    ├─ Ranking
    ├─ Allocation
    ├─ Execution
    ├─ Position Manager
    ├─ Portfolio Manager
    └─ Risk Manager
    │
    ▼
Exchange Layer
    │
    ├─ Binance
    └─ Indodax
    │
    ▼
PostgreSQL

---

# CORE MODULES

## Exchange Layer

Purpose:

Menghubungkan seluruh exchange.

Implementations:

- BinanceExchange
- IndodaxExchange

Responsibilities:

- get balances
- get markets
- get orderbook
- place order
- cancel order
- get positions

---

# Market Scanner

Purpose:

Mengumpulkan seluruh data market.

Interval:

5 detik

Collected Data:

- bid
- ask
- spread
- volume
- trade count
- volatility
- depth
- imbalance

Output:

Market Snapshot

---

# Feature Engine

Mengubah market data menjadi score.

Features:

- spread score
- liquidity score
- volatility score
- momentum score
- depth score
- fill probability

---

# Opportunity Engine

Menghitung potensi profit.

Output:

Opportunity Score

0 - 100

---

# Safety Engine

Menghitung risiko market.

Output:

Safety Score

0 - 100

---

# Confidence Engine

Menghitung keyakinan sistem.

Output:

Confidence Score

0 - 100

---

# Ranking Engine

Formula:

Final Score

=
Opportunity Score × 50%

+
Safety Score × 30%

+
Confidence Score × 20%

Output:

Ranked Opportunities

---

# Trade Decision Engine

Trade hanya boleh jika:

Final Score >= 70

AND

Safety >= 60

AND

Confidence >= 60

Jika tidak:

NO TRADE

---

# Capital Allocator

Purpose:

Menentukan modal yang digunakan.

Configuration:

Total Capital

20 juta

Active Capital

50%

Reserve Capital

50%

Rules:

Score > 90

70% active capital

Score 80-90

50% active capital

Score 70-80

25% active capital

Score < 70

No Trade

---

# Execution Engine

Allowed:

- LIMIT
- LIMIT MAKER

Avoid:

- MARKET ORDER

Exception:

Emergency Exit

Responsibilities:

- place entry
- place exit
- cancel order
- manage order

---

# Position Manager

Responsibilities:

- open position
- close position
- monitor position
- update pnl

States:

OPEN
PARTIAL
FILLED
EXITING
CLOSED
FAILED

---

# Portfolio Manager

Responsibilities:

- total equity
- active capital
- reserve capital
- exchange exposure
- daily pnl
- monthly pnl

---

# Risk Manager

Rules:

Daily Loss Limit

1%

Weekly Loss Limit

3%

Monthly Loss Limit

5%

Max Pair Exposure

20%

Max Active Exposure

50%

Max Open Position

3

---

# Circuit Breaker

Purpose:

Menghentikan bot jika kondisi abnormal.

Triggers:

5 losing trades berturut-turut

OR

daily loss limit tercapai

OR

exchange unstable

Action:

Pause Trading

---

# Exchange Health Monitor

States:

HEALTHY
DEGRADED
OFFLINE

Checks:

- api latency
- websocket latency
- failed requests

Rules:

OFFLINE

→ No New Orders

---

# Reconciliation Engine

Purpose:

Menyamakan data lokal dan exchange.

Checks:

- balances
- orders
- positions

Interval:

60 detik

If mismatch:

Alert + Pause Trading

---

# Fee Engine

Purpose:

Menghitung biaya trading.

Formula:

Expected Profit

-

Maker Fee

-

Slippage

=

Expected Net Profit

Trade hanya boleh jika:

Expected Net Profit > 0

---

# Audit Trail

Setiap trade harus menyimpan alasan.

Example:

{
  "symbol":"SOLUSDT",
  "score":88,
  "confidence":82,
  "reason":[
    "high_volume",
    "good_spread",
    "high_liquidity"
  ]
}

---

# PAPER TRADING ENGINE

Purpose:

Validasi strategi tanpa uang asli.

Mode:

PAPER

LIVE

Configurable dari portal.

---

# WEB PORTAL

Technology:

Fastify
EJS
Bootstrap

---

# Dashboard

Displays:

- total equity
- total pnl
- daily pnl
- monthly pnl
- exchange balances
- open positions
- top opportunities

---

# Opportunity Board

Displays:

- rank
- exchange
- pair
- opportunity score
- safety score
- confidence
- final score

---

# Position Screen

Displays:

- open positions
- pnl
- holding time

---

# Settings

Capital Settings

- active capital %
- reserve capital %

Risk Settings

- stop loss
- exposure

Opportunity Settings

- minimum score
- minimum confidence

---

# Bot Controls

Buttons:

START

PAUSE

STOP

EMERGENCY STOP

---

# Notifications

Telegram

Events:

- trade opened
- trade closed
- stop loss
- kill switch
- exchange offline
- reconciliation failed

---

# DATABASE TABLES

settings

balances

orders

fills

positions

market_snapshots

opportunities

rankings

portfolio_snapshots

daily_pnl

monthly_pnl

audit_logs

system_events

alerts

---

# DIRECTORY STRUCTURE

src/

├── app.ts

├── exchange/
│   ├── Exchange.ts
│   ├── BinanceExchange.ts
│   └── IndodaxExchange.ts

├── scanner/

├── feature/

├── ranking/

├── allocation/

├── execution/

├── position/

├── portfolio/

├── risk/

├── reconciliation/

├── health/

├── notification/

├── portal/

├── db/

└── shared/

---

# DEVELOPMENT PHASES

## PHASE 0

Project Setup

Goal:

Project bisa jalan.

Deliverables:

- Fastify
- PostgreSQL
- Dockerfile
- Config
- Logger

Exit Criteria:

App berjalan dalam Docker.

---

## PHASE 1

Exchange Integration

Goal:

Koneksi ke Binance dan Indodax.

Deliverables:

- get balances
- get orderbook
- get markets

Exit Criteria:

Data tampil di portal.

---

## PHASE 2

Scanner

Goal:

Mengumpulkan market data.

Deliverables:

- scanner
- snapshots
- persistence

Exit Criteria:

Market data tersimpan.

---

## PHASE 3

Feature Engine

Goal:

Menghasilkan score.

Deliverables:

- spread score
- liquidity score
- volatility score

Exit Criteria:

Setiap pair memiliki score.

---

## PHASE 4

Ranking Engine

Goal:

Ranking seluruh pair.

Exit Criteria:

Top opportunities muncul di portal.

---

## PHASE 5

Portfolio Manager

Goal:

Melihat kondisi modal.

Exit Criteria:

Portfolio dashboard aktif.

---

## PHASE 6

Risk Manager

Goal:

Melindungi modal.

Exit Criteria:

Risk rules berjalan.

---

## PHASE 7

Paper Trading

Goal:

Simulasi penuh.

Duration:

14 hari minimum

Exit Criteria:

- tidak ada bug
- tidak ada mismatch
- tidak ada order corruption

---

## PHASE 8

Dry Live

Modal:

Rp500.000

Binance:
250 ribu

Indodax:
250 ribu

Duration:

14 hari

Target:

Tidak rugi besar.

Exit Criteria:

Drawdown < 3%

---

## PHASE 9

Small Live

Modal:

Rp2.000.000

Duration:

30 hari

Target:

Profit positif.

Exit Criteria:

Return > 0

Drawdown < 5%

---

## PHASE 10

Medium Live

Modal:

Rp5.000.000

Duration:

30 hari

Target:

2% - 3%

Exit Criteria:

Konsisten.

---

## PHASE 11

Full Capital

Modal:

Rp10.000.000 - Rp20.000.000

Target:

3% - 6%

Drawdown < 5%

---

# GO / NO GO CHECKLIST

Sebelum memakai uang asli:

✓ Scanner stabil

✓ Ranking stabil

✓ Risk manager aktif

✓ Circuit breaker aktif

✓ Reconciliation aktif

✓ Telegram aktif

✓ Paper trading 14 hari sukses

✓ Tidak ada mismatch posisi

✓ Tidak ada bug kritis

✓ Tidak ada order nyangkut

Jika salah satu gagal:

NO GO

---

# DEFINITION OF SUCCESS

Bot dianggap sukses jika:

- survive 90 hari
- drawdown < 5%
- return > deposito
- profit > biaya VPS
- tidak ada incident kritis
- mampu memilih peluang secara otomatis
- mampu diam ketika tidak ada peluang

END OF DOCUMENT