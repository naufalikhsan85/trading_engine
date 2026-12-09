# API_SPEC.md

## Adaptive Opportunity Hunter (AOH)

Version: 1.0

Status: Source of Truth

---

# API PRINCIPLES

## Rule #1

Portal hanya berbicara ke API.

Tidak boleh akses database langsung.

---

## Rule #2

Semua response menggunakan format yang sama.

---

## Standard Response

Success:

```json
{
  "success": true,
  "data": {}
}
```

---

Error:

```json
{
  "success": false,
  "error": {
    "code": "ERROR_CODE",
    "message": "Description"
  }
}
```

---

# HEALTH

## GET /api/health

Purpose:

Health check.

Response:

```json
{
  "success": true,
  "data": {
    "status": "HEALTHY"
  }
}
```

---

# DASHBOARD

## GET /api/dashboard

Purpose:

Dashboard summary.

Response:

```json
{
  "success": true,
  "data": {
    "totalEquity": 10000000,
    "activeCapital": 5000000,
    "reserveCapital": 5000000,
    "dailyPnl": 100000,
    "monthlyPnl": 300000
  }
}
```

---

# PORTFOLIO

## GET /api/portfolio

Response:

```json
{
  "success": true,
  "data": {
    "totalEquity": 10000000,
    "realizedPnl": 200000,
    "unrealizedPnl": 50000,
    "activeExposure": 25
  }
}
```

---

# BALANCES

## GET /api/balances

Response:

```json
{
  "success": true,
  "data": [
    {
      "exchange": "BINANCE",
      "asset": "USDT",
      "available": 100
    }
  ]
}
```

---

# OPPORTUNITIES

## GET /api/opportunities

Purpose:

Top ranked opportunities.

Query:

```http
GET /api/opportunities?limit=20
```

Response:

```json
{
  "success": true,
  "data": [
    {
      "rank": 1,
      "exchange": "BINANCE",
      "symbol": "SOLUSDT",
      "score": 88,
      "confidence": 82
    }
  ]
}
```

---

# RANKINGS

## GET /api/rankings

Purpose:

Ranking history.

Query:

```http
GET /api/rankings?hours=24
```

---

# POSITIONS

## GET /api/positions

Purpose:

Open positions.

Response:

```json
{
  "success": true,
  "data": [
    {
      "id": 1,
      "exchange": "BINANCE",
      "symbol": "SOLUSDT",
      "entryPrice": 100,
      "currentPrice": 105,
      "quantity": 10,
      "pnl": 50
    }
  ]
}
```

---

## GET /api/positions/:id

Position detail.

---

# ORDERS

## GET /api/orders

Query:

```http
GET /api/orders?status=OPEN
```

---

## GET /api/orders/:id

Order detail.

---

# TRADE HISTORY

## GET /api/trades

Purpose:

Trade history.

Query:

```http
GET /api/trades?limit=100
```

---

# SETTINGS

## GET /api/settings

Response:

```json
{
  "success": true,
  "data": {
    "activeCapitalPct": 50,
    "reserveCapitalPct": 50,
    "minScore": 70,
    "minConfidence": 60
  }
}
```

---

## PUT /api/settings

Purpose:

Update settings.

Request:

```json
{
  "activeCapitalPct": 50,
  "reserveCapitalPct": 50,
  "minScore": 70,
  "minConfidence": 60
}
```

---

# RISK SETTINGS

## GET /api/settings/risk

---

## PUT /api/settings/risk

Request:

```json
{
  "dailyStopLoss": 1,
  "weeklyStopLoss": 3,
  "monthlyStopLoss": 5,
  "maxExposure": 20,
  "maxOpenPositions": 3
}
```

---

# BOT CONTROL

## POST /api/bot/start

Purpose:

Start trading.

Response:

```json
{
  "success": true
}
```

---

## POST /api/bot/pause

Purpose:

Pause trading.

---

## POST /api/bot/stop

Purpose:

Stop trading.

---

## POST /api/bot/emergency-stop

Purpose:

Emergency stop.

Actions:

* cancel orders
* disable new trades

---

# BOT STATUS

## GET /api/bot/status

Response:

```json
{
  "success": true,
  "data": {
    "status": "RUNNING",
    "paperMode": true
  }
}
```

Status:

```text
RUNNING
PAUSED
STOPPED
EMERGENCY
```

---

# PAPER MODE

## POST /api/bot/paper-mode

Request:

```json
{
  "enabled": true
}
```

---

# SYSTEM EVENTS

## GET /api/system/events

Query:

```http
GET /api/system/events?limit=100
```

---

# ALERTS

## GET /api/alerts

Response:

```json
{
  "success": true,
  "data": []
}
```

---

# RECONCILIATION

## GET /api/reconciliation

Latest reconciliation results.

---

## POST /api/reconciliation/run

Manual reconciliation.

---

# EXCHANGE HEALTH

## GET /api/exchange-health

Response:

```json
{
  "success": true,
  "data": [
    {
      "exchange": "BINANCE",
      "status": "HEALTHY",
      "latencyMs": 42
    }
  ]
}
```

---

# AUDIT LOGS

## GET /api/audit-logs

Query:

```http
GET /api/audit-logs?limit=100
```

---

# TRADE JOURNAL

## GET /api/trade-journal

Purpose:

Review why trades happened.

---

## GET /api/trade-journal/:positionId

Detailed trade reasoning.

---

# ADMIN ACTIONS

## POST /api/admin/restart-engine

Purpose:

Restart engine.

---

## POST /api/admin/reload-settings

Purpose:

Reload runtime settings.

---

# PAGINATION STANDARD

Query:

```http
?page=1&limit=50
```

Response:

```json
{
  "success": true,
  "data": [],
  "pagination": {
    "page": 1,
    "limit": 50,
    "total": 500
  }
}
```

---

# SECURITY

V1

Simple Session Login

No OAuth

No Multi User

No RBAC

Single Admin User

---

# SUCCESS CRITERIA

API dianggap selesai jika:

* Portal dapat berjalan penuh
* Semua setting dapat diubah
* Bot dapat dikontrol
* Trade dapat diaudit
* Portfolio dapat dimonitor
* Risk dapat dimonitor
* Health dapat dimonitor

```
```
