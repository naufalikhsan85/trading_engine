# TASKS.md

## Adaptive Opportunity Hunter (AOH)

Version: 1.0

Status: Implementation Roadmap

---

# DEVELOPMENT STRATEGY

Rules:

1. Selesaikan task secara berurutan
2. Jangan lompat phase
3. Semua task harus memiliki acceptance criteria
4. Tidak boleh masuk phase berikutnya jika phase sebelumnya gagal
5. Semua task harus buildable

---

# PHASE 0

PROJECT BOOTSTRAP

Goal:

Project dapat dijalankan.

---

## T001

Initialize Project

Deliverables:

* package.json
* tsconfig.json
* eslint
* prettier

Acceptance:

```bash
npm install
npm run build
```

sukses

---

## T002

Create Folder Structure

Deliverables:

```text
src/

exchange/
scanner/
ranking/
execution/
risk/
portal/
db/
shared/
```

Acceptance:

struktur sesuai architecture

---

## T003

Fastify Bootstrap

Deliverables:

* Fastify app
* health route

Acceptance:

```http
GET /api/health
```

returns 200

---

## T004

Environment Loader

Deliverables:

* .env
* config service

Acceptance:

config dapat dibaca

---

## T005

Logger

Deliverables:

* pino logger

Acceptance:

log muncul

---

# PHASE 1

DATABASE

---

## T006

PostgreSQL Connection

Acceptance:

database connected

---

## T007

Migration System

Acceptance:

migration dapat dijalankan

---

## T008

Create Settings Table

Acceptance:

CRUD berhasil

---

## T009

Create Orders Table

Acceptance:

CRUD berhasil

---

## T010

Create Positions Table

Acceptance:

CRUD berhasil

---

## T011

Create Balances Table

Acceptance:

CRUD berhasil

---

## T012

Create Audit Logs

Acceptance:

CRUD berhasil

---

# PHASE 2

PORTAL FOUNDATION

---

## T013

Login Page

Acceptance:

single admin login

---

## T014

Dashboard Layout

Acceptance:

dashboard render

---

## T015

Navigation Menu

Acceptance:

navigation bekerja

---

## T016

Settings Page

Acceptance:

setting tersimpan

---

# PHASE 3

BINANCE INTEGRATION

---

## T017

Binance Client

Acceptance:

connection success

---

## T018

Get Balances

Acceptance:

saldo tampil

---

## T019

Get Markets

Acceptance:

market list tampil

---

## T020

Get Orderbook

Acceptance:

orderbook tampil

---

## T021

Place Order

Acceptance:

test order berhasil

---

## T022

Cancel Order

Acceptance:

cancel berhasil

---

# PHASE 4

INDODAX INTEGRATION

---

## T023

Indodax Client

Acceptance:

connection success

---

## T024

Get Balances

Acceptance:

saldo tampil

---

## T025

Get Markets

Acceptance:

market tampil

---

## T026

Get Orderbook

Acceptance:

orderbook tampil

---

## T027

Place Order

Acceptance:

test order berhasil

---

## T028

Cancel Order

Acceptance:

cancel berhasil

---

# PHASE 5

MARKET SCANNER

---

## T029

Scanner Service

Acceptance:

scheduler berjalan

---

## T030

Market Snapshot Storage

Acceptance:

snapshot tersimpan

---

## T031

Multi Exchange Scanner

Acceptance:

Binance + Indodax

---

## T032

Scanner Dashboard

Acceptance:

snapshot tampil

---

# PHASE 6

FEATURE ENGINE

---

## T033

Spread Score

Acceptance:

score dihitung

---

## T034

Liquidity Score

Acceptance:

score dihitung

---

## T035

Volatility Score

Acceptance:

score dihitung

---

## T036

Momentum Score

Acceptance:

score dihitung

---

## T037

Depth Score

Acceptance:

score dihitung

---

## T038

Fill Probability

Acceptance:

score dihitung

---

# PHASE 7

RANKING ENGINE

---

## T039

Opportunity Engine

Acceptance:

opportunity score tersedia

---

## T040

Safety Engine

Acceptance:

safety score tersedia

---

## T041

Confidence Engine

Acceptance:

confidence score tersedia

---

## T042

Ranking Engine

Acceptance:

ranking tersedia

---

## T043

Opportunity Board UI

Acceptance:

top opportunities tampil

---

# PHASE 8

PORTFOLIO

---

## T044

Portfolio Manager

Acceptance:

equity dihitung

---

## T045

Portfolio Snapshot

Acceptance:

snapshot tersimpan

---

## T046

Portfolio Dashboard

Acceptance:

dashboard tampil

---

# PHASE 9

RISK MANAGEMENT

---

## T047

Exposure Control

Acceptance:

limit bekerja

---

## T048

Daily Stop Loss

Acceptance:

trigger bekerja

---

## T049

Weekly Stop Loss

Acceptance:

trigger bekerja

---

## T050

Monthly Stop Loss

Acceptance:

trigger bekerja

---

## T051

Circuit Breaker

Acceptance:

pause otomatis

---

# PHASE 10

EXECUTION

---

## T052

Execution Engine

Acceptance:

order dibuat

---

## T053

Position Manager

Acceptance:

position dibuat

---

## T054

Trade Journal

Acceptance:

alasan tersimpan

---

## T055

Order Tracking

Acceptance:

status update

---

# PHASE 11

HEALTH & RECONCILIATION

---

## T056

Exchange Health Monitor

Acceptance:

status exchange tersedia

---

## T057

Reconciliation Engine

Acceptance:

order cocok

---

## T058

Balance Reconciliation

Acceptance:

balance cocok

---

## T059

Position Reconciliation

Acceptance:

position cocok

---

# PHASE 12

NOTIFICATIONS

---

## T060

Telegram Integration

Acceptance:

message terkirim

---

## T061

Trade Alerts

Acceptance:

alert terkirim

---

## T062

Error Alerts

Acceptance:

alert terkirim

---

# PHASE 13

PAPER TRADING

---

## T063

Paper Mode

Acceptance:

trade virtual

---

## T064

Virtual Position Engine

Acceptance:

pnl virtual

---

## T065

Paper Trading Dashboard

Acceptance:

paper metrics tampil

---

# PHASE 14

LIVE TRADING

---

## T066

Live Mode Toggle

Acceptance:

switch berhasil

---

## T067

Live Execution Validation

Acceptance:

order real berhasil

---

## T068

Dry Live Test

Capital:

Rp500.000

Acceptance:

7 hari tanpa critical issue

---

# PHASE 15

PRODUCTION HARDENING

---

## T069

Startup Recovery

Acceptance:

resume state berhasil

---

## T070

Crash Recovery

Acceptance:

recovery berhasil

---

## T071

Audit Review

Acceptance:

trade dapat ditelusuri

---

## T072

Performance Review

Acceptance:

cpu < 50%

ram < 2GB

---

# GO LIVE CHECKLIST

Semua harus TRUE

[ ] Binance OK

[ ] Indodax OK

[ ] Scanner OK

[ ] Ranking OK

[ ] Risk OK

[ ] Circuit Breaker OK

[ ] Reconciliation OK

[ ] Health Monitor OK

[ ] Telegram OK

[ ] Paper Trading 7 Hari

[ ] Dry Live 7 Hari

[ ] No Critical Bugs

---

# PRODUCTION CAPITAL ROADMAP

Stage 1

Paper Trading

7 hari

---

Stage 2

Rp500.000

7 hari

---

Stage 3

Rp2.000.000

30 hari

---

Stage 4

Rp5.000.000

30 hari

---

Stage 5

Rp10.000.000+

Jika seluruh metrik stabil

---

# FINAL SUCCESS CRITERIA

Bot dianggap berhasil jika:

* profit > biaya VPS
* return > deposito
* drawdown < 5%
* tidak ada mismatch posisi
* tidak ada critical bug
* stabil selama 90 hari

```
```
