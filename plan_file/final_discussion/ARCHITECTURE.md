# ARCHITECTURE.md

## Adaptive Opportunity Hunter (AOH)

Version: 1.0

Status: Source of Truth

---

# ARCHITECTURAL PRINCIPLES

## Principle 1

Keep It Simple

Prioritaskan kesederhanaan dibanding kompleksitas.

---

## Principle 2

Single Process Application

V1 berjalan dalam:

* 1 NodeJS Process
* 1 PostgreSQL Database

---

## Principle 3

Database First

Database adalah source of truth.

---

## Principle 4

Service Oriented

Business logic tidak boleh berada di controller.

---

## Principle 5

Trading Safety First

Semua keputusan trading harus melewati Risk Manager.

---

# LAYERED ARCHITECTURE

```text
Controllers
    │
    ▼
Services
    │
    ▼
Repositories
    │
    ▼
Database
```

---

# CONTROLLER RULES

Controller hanya boleh:

* menerima request
* validasi request
* memanggil service
* mengembalikan response

Controller tidak boleh:

* query database
* trading logic
* business logic

---

# SERVICE RULES

Service bertanggung jawab untuk:

* business logic
* orchestration
* workflow

Contoh:

PositionService

RiskService

RankingService

ScannerService

---

# REPOSITORY RULES

Repository bertanggung jawab:

* CRUD
* database query

Tidak boleh ada business logic.

---

# MODULE STRUCTURE

exchange/
scanner/
feature/
ranking/
allocation/
execution/
position/
portfolio/
risk/
reconciliation/
health/
notification/
portal/
db/
shared/

---

# DEPENDENCY RULES

Allowed:

Controller
→ Service

Service
→ Repository

Repository
→ Database

---

Forbidden:

Controller
→ Database

Controller
→ Repository

Repository
→ Service

---

# EXCHANGE ABSTRACTION

Interface:

Exchange

Implementations:

BinanceExchange

IndodaxExchange

Trading Engine hanya boleh mengenal:

Exchange Interface

Tidak boleh mengenal implementasi spesifik.

---

# TRADING FLOW

Scanner

↓

Feature Engine

↓

Ranking Engine

↓

Risk Manager

↓

Allocation

↓

Execution

↓

Position Manager

---

# SAFETY FLOW

Order Candidate

↓

Risk Manager

↓

Circuit Breaker

↓

Exchange Health

↓

Execution

---

# RECONCILIATION FLOW

Database

↓

Exchange

↓

Compare

↓

Match

↓

Resume

atau

Pause Trading

---

# DATABASE OWNERSHIP

Orders Table

Owned By:

Execution Engine

---

Positions Table

Owned By:

Position Manager

---

Portfolio Table

Owned By:

Portfolio Manager

---

Rankings Table

Owned By:

Ranking Engine

---

# EVENT LOGGING

Semua modul wajib mencatat:

INFO

WARNING

ERROR

CRITICAL

ke:

system_events

---

# ERROR HANDLING

Recoverable

↓

Log

Retry

Continue

---

Critical

↓

Alert

Pause Trading

Manual Review

---

# V1 SUCCESS CRITERIA

Arsitektur dianggap berhasil jika:

* mudah dipahami
* mudah diuji
* mudah dikembangkan
* mudah dipulihkan setelah restart
* aman untuk trading modal kecil

```
```
