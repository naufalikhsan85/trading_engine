# TRADING_RULES.md

## Adaptive Opportunity Hunter (AOH)

Version: 1.0

Status: Source of Truth

---

# PURPOSE

Dokumen ini mendefinisikan seluruh aturan trading yang digunakan oleh AOH.

Semua keputusan trading harus mengikuti aturan dalam dokumen ini.

Jika terjadi konflik antara kode dan dokumen ini, maka dokumen ini menjadi acuan utama.

---

# CORE PRINCIPLES

## Rule #1

Protect Capital First.

## Rule #2

No Trade Is A Valid Decision.

## Rule #3

Risk Before Profit.

## Rule #4

Expected Net Profit Must Be Positive.

## Rule #5

Never Average Down.

---

# MARKET ELIGIBILITY

Pair hanya boleh dipertimbangkan jika memenuhi seluruh syarat berikut.

## Volume Filter

Binance

Minimum Volume 24h:

```text
>= 10.000.000 USDT
```

Indodax

Minimum Volume 24h:

```text
>= Rp500.000.000
```

---

## Spread Filter

Spread harus lebih besar dari fee.

Rule:

```text
Spread > (Maker Fee x 3)
```

Jika tidak memenuhi:

```text
Reject
```

---

## Orderbook Filter

Depth minimum:

```text
Bid Depth > Threshold
Ask Depth > Threshold
```

Threshold dapat dikonfigurasi.

---

# SCORING SYSTEM

Semua pair dihitung menggunakan score 0-100.

---

## Spread Score

Bobot:

25%

Semakin besar spread yang sehat:

Semakin tinggi score.

---

## Liquidity Score

Bobot:

20%

Mengukur:

* volume
* depth
* fill probability

---

## Volatility Score

Bobot:

20%

Mengukur:

* ATR
* price movement

Volatilitas terlalu rendah:

Score turun.

Volatilitas ekstrem:

Score turun.

---

## Momentum Score

Bobot:

15%

Mengukur:

* short trend
* market strength

---

## Depth Score

Bobot:

10%

Mengukur:

* orderbook quality

---

## Fill Probability

Bobot:

10%

Mengukur kemungkinan order terisi.

---

# OPPORTUNITY SCORE

Formula:

```text
Opportunity Score

=
Spread Score * 0.25
+
Liquidity Score * 0.20
+
Volatility Score * 0.20
+
Momentum Score * 0.15
+
Depth Score * 0.10
+
Fill Probability * 0.10
```

Range:

```text
0 - 100
```

---

# SAFETY SCORE

## Positive Factors

* Liquidity

* Volume Stability

* Orderbook Depth

* Market Maturity

---

## Negative Factors

* Pump Risk

* Thin Liquidity

* Abnormal Spread

* Extreme Volatility

---

Output:

```text
0 - 100
```

---

# CONFIDENCE SCORE

Confidence menunjukkan keyakinan sistem terhadap data yang digunakan.

Faktor:

* data freshness
* market stability
* signal agreement

Output:

```text
0 - 100
```

---

# FINAL SCORE

Formula:

```text
Final Score

=
Opportunity Score * 0.50

+
Safety Score * 0.30

+
Confidence Score * 0.20
```

---

# ENTRY RULES

Trade hanya boleh dilakukan jika:

```text
Final Score >= 70
```

AND

```text
Safety Score >= 60
```

AND

```text
Confidence Score >= 60
```

Jika tidak:

```text
NO TRADE
```

---

# CAPITAL MANAGEMENT

## Initial Configuration

Active Capital

50%

Reserve Capital

50%

---

## Position Sizing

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

```text
No Trade
```

---

# EXPOSURE RULES

## Max Exposure Per Pair

```text
20%
```

## Max Active Exposure

```text
50%
```

## Max Open Positions

```text
3
```

---

# ORDER RULES

Allowed:

* LIMIT
* LIMIT_MAKER

Avoid:

* MARKET ORDER

Exception:

Emergency Exit

---

# EXPECTED NET PROFIT RULE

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

Jika hasil negatif:

```text
Reject Trade
```

---

# TAKE PROFIT RULE

Target profit dinamis.

Default:

```text
0.4% - 1.0%
```

Menyesuaikan:

* spread
* volatility
* liquidity

---

# POSITION TIMEOUT

Soft Timeout

```text
4 Jam
```

Hard Timeout

```text
24 Jam
```

---

Soft Timeout:

Kirim warning.

---

Hard Timeout:

Forced Exit Review.

---

# EXIT RULES

Exit jika:

## Take Profit Hit

atau

## Risk Triggered

atau

## Timeout Triggered

atau

## Circuit Breaker Triggered

---

# DAILY RISK LIMIT

Jika:

```text
Daily PnL <= -1%
```

Maka:

```text
Pause Trading
```

---

# WEEKLY RISK LIMIT

Jika:

```text
Weekly PnL <= -3%
```

Maka:

```text
Pause Trading
```

---

# MONTHLY RISK LIMIT

Jika:

```text
Monthly PnL <= -5%
```

Maka:

```text
Kill Switch
```

---

# CIRCUIT BREAKER

Trigger jika:

## Consecutive Loss

```text
5 Trade Berturut-turut Rugi
```

atau

## Daily Stop Loss Hit

atau

## Exchange Offline

atau

## Reconciliation Failed

---

Action:

```text
Pause Trading
Cancel New Orders
Send Alert
```

---

# EXCHANGE HEALTH RULES

States:

```text
HEALTHY
DEGRADED
OFFLINE
```

---

OFFLINE

Rules:

```text
No New Orders
```

---

DEGRADED

Rules:

```text
Reduce Position Size
```

---

# RECONCILIATION RULES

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

```text
Pause Trading
Send Telegram Alert
Require Manual Review
```

---

# PAPER TRADING RULES

Minimum:

```text
7 Hari
```

Requirements:

* No critical bugs
* No reconciliation failures
* No position mismatch

---

# DRY LIVE RULES

Capital:

```text
Rp500.000
```

Duration:

```text
7 Hari
```

Requirements:

* Real orders succeed
* Real fills succeed
* Real balance tracking succeeds

---

# GO LIVE REQUIREMENTS

Semua syarat berikut wajib terpenuhi:

✓ Paper Trading Sukses

✓ Dry Live Sukses

✓ Risk Manager Aktif

✓ Circuit Breaker Aktif

✓ Reconciliation Aktif

✓ Telegram Alert Aktif

✓ Tidak Ada Critical Bug

Jika salah satu gagal:

```text
NO GO
```

---

# FINAL OBJECTIVE

Target sistem bukan:

* Trading sebanyak mungkin

Target sistem adalah:

* Survive
* Protect Capital
* Generate Consistent Return
* Scale Gradually

Motto:

"Survive First. Profit Second. Scale Last."

```
```
