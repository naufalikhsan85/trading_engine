# DATABASE.md

## Adaptive Opportunity Hunter (AOH)

Version: 1.0

Status: Source of Truth

---

# DATABASE PRINCIPLES

Database bukan hanya tempat penyimpanan.

Database adalah:

* Single Source of Truth
* Audit Trail
* Trading History
* Recovery Mechanism

---

# RULES

## Rule #1

Tidak boleh ada delete.

Gunakan:

```sql
status
deleted_at
```

---

## Rule #2

Semua perubahan penting harus dapat diaudit.

---

## Rule #3

Semua order exchange harus tersimpan.

---

## Rule #4

Semua fill exchange harus tersimpan.

---

# SETTINGS

## settings

Menyimpan konfigurasi sistem.

```sql
id

active_capital_pct
reserve_capital_pct

min_score
min_confidence

daily_stop_loss
weekly_stop_loss
monthly_stop_loss

max_pair_exposure
max_active_exposure

max_open_positions

paper_mode

created_at
updated_at
```

---

# EXCHANGE ACCOUNTS

## exchange_accounts

```sql
id

exchange

api_key_name

is_enabled

created_at
updated_at
```

---

# BALANCES

## balances

Snapshot saldo exchange.

```sql
id

exchange

asset

available

locked

total

snapshot_time

created_at
```

---

# MARKET DATA

## market_snapshots

Data market hasil scanner.

```sql
id

exchange

symbol

bid
ask

spread

volume_24h

volatility

bid_depth
ask_depth

imbalance

snapshot_time

created_at
```

Retention:

7 hari

---

# OPPORTUNITY

## opportunities

Hasil feature extraction.

```sql
id

exchange
symbol

spread_score
liquidity_score
volatility_score
momentum_score
depth_score
fill_probability

created_at
```

---

# RANKINGS

## rankings

Hasil ranking engine.

```sql
id

exchange
symbol

opportunity_score
safety_score
confidence_score

final_score

rank

created_at
```

---

# ORDERS

## orders

Order yang dikirim ke exchange.

```sql
id

exchange

exchange_order_id

symbol

side

price

quantity

filled_quantity

status

created_at
updated_at
```

---

# ORDER STATUS

Enum:

```text
PENDING

PLACED

PARTIAL

FILLED

CANCELLED

REJECTED

FAILED
```

---

# FILLS

## fills

Semua trade execution.

```sql
id

exchange

exchange_trade_id

order_id

symbol

side

price

quantity

fee

fee_asset

executed_at

created_at
```

---

# POSITIONS

## positions

Posisi trading.

```sql
id

exchange

symbol

side

entry_price

exit_price

quantity

realized_pnl

unrealized_pnl

status

opened_at
closed_at

created_at
updated_at
```

---

# POSITION STATUS

```text
OPEN

PARTIAL

EXITING

CLOSED

FAILED
```

---

# POSITION AUDIT

## position_events

Semua perubahan posisi.

```sql
id

position_id

event_type

message

created_at
```

---

# PORTFOLIO SNAPSHOTS

## portfolio_snapshots

Digunakan untuk equity curve.

```sql
id

total_equity

active_capital

reserve_capital

realized_pnl

unrealized_pnl

snapshot_time

created_at
```

---

# DAILY PNL

## daily_pnl

```sql
id

date

realized_pnl

unrealized_pnl

equity

return_pct

created_at
```

---

# MONTHLY PNL

## monthly_pnl

```sql
id

year

month

realized_pnl

return_pct

drawdown_pct

created_at
```

---

# AUDIT LOGS

## audit_logs

Sangat penting.

Semua keputusan trading masuk sini.

```sql
id

event_type

entity_type

entity_id

message

metadata_json

created_at
```

Example:

```json
{
  "symbol":"SOLUSDT",
  "score":88,
  "safety":82,
  "confidence":90
}
```

---

# TRADE JOURNAL

## trade_journal

Menyimpan alasan entry.

```sql
id

position_id

exchange

symbol

opportunity_score

safety_score

confidence_score

reason_json

created_at
```

Example:

```json
{
  "reasons":[
    "high_volume",
    "healthy_spread",
    "strong_liquidity"
  ]
}
```

---

# SYSTEM EVENTS

## system_events

Semua event sistem.

```sql
id

level

source

message

metadata_json

created_at
```

Level:

```text
INFO

WARNING

ERROR

CRITICAL
```

---

# ALERTS

## alerts

Alert yang dikirim ke Telegram.

```sql
id

type

message

is_sent

sent_at

created_at
```

---

# RECONCILIATION

## reconciliation_logs

Pencatatan proses sinkronisasi.

```sql
id

exchange

status

details

created_at
```

Status:

```text
SUCCESS

WARNING

FAILED
```

---

# HEALTH CHECK

## exchange_health

Status exchange.

```sql
id

exchange

status

latency_ms

last_success

created_at
```

Status:

```text
HEALTHY

DEGRADED

OFFLINE
```

---

# INDEXES

Mandatory:

orders(exchange_order_id)

fills(exchange_trade_id)

positions(status)

positions(symbol)

rankings(created_at)

market_snapshots(symbol)

portfolio_snapshots(snapshot_time)

---

# RETENTION POLICY

market_snapshots

7 hari

---

rankings

30 hari

---

opportunities

30 hari

---

orders

permanent

---

fills

permanent

---

positions

permanent

---

audit_logs

permanent

---

# RECOVERY STRATEGY

Saat restart:

1. Load settings

2. Load balances

3. Load open positions

4. Load open orders

5. Reconcile exchange

6. Resume trading

Jika mismatch:

PAUSE BOT

Require Manual Review

---

# DATABASE SUCCESS CRITERIA

Database dianggap benar jika:

* tidak ada order hilang
* tidak ada fill hilang
* tidak ada posisi hilang
* dapat recovery setelah restart
* dapat melakukan reconciliation
* seluruh keputusan dapat diaudit

```
```
