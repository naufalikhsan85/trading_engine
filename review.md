# CLAUDE_CHALLENGE.md

## Purpose

Sebelum implementasi dimulai, Claude wajib menjawab seluruh pertanyaan berikut.

Jika tidak dapat menjawab dengan jelas dan meyakinkan, maka desain harus direvisi.

---

# SECTION 1

TRADING EDGE

## Q1

Apa sebenarnya edge trading dari AOH?

Jelaskan secara spesifik.

Mengapa bot ini menghasilkan profit?

Bukan menjelaskan scoring.

Jelaskan mengapa harga kemungkinan bergerak sesuai posisi yang diambil.

---

## Q2

Jika seluruh market memiliki:

* spread bagus
* liquidity bagus
* volatility bagus

mengapa hanya sebagian yang layak dibeli?

Apa pembeda utamanya?

---

## Q3

Apakah sistem ini:

* trend following
* momentum
* breakout
* mean reversion
* orderflow

atau kombinasi?

Jelaskan.

---

## Q4

Apa bukti bahwa kombinasi score berikut memiliki predictive power?

* spread
* liquidity
* volatility
* momentum
* depth

---

## Q5

Apakah score hanya mengukur market quality?

Atau benar-benar mengukur future return?

Jelaskan perbedaannya.

---

# SECTION 2

RISK MANAGEMENT

## Q6

Dalam kondisi market crash 20% dalam 1 jam.

Apa yang terjadi?

Jelaskan langkah demi langkah.

---

## Q7

Jika Binance offline saat posisi terbuka.

Apa yang dilakukan sistem?

---

## Q8

Jika Indodax API timeout selama 10 menit.

Apa yang terjadi?

---

## Q9

Jika posisi rugi 10 kali berturut-turut.

Apa yang dilakukan sistem?

---

## Q10

Bagaimana sistem mencegah:

death by thousand cuts?

yaitu:

profit kecil

loss kecil

profit kecil

loss kecil

akhirnya kalah oleh fee.

---

# SECTION 3

EXECUTION

## Q11

Apa yang terjadi jika:

BUY berhasil

tetapi database gagal update?

---

## Q12

Apa yang terjadi jika:

database update berhasil

tetapi order gagal?

---

## Q13

Apa yang terjadi jika:

partial fill 30%

terjadi?

---

## Q14

Apa yang terjadi jika:

bot restart saat posisi masih terbuka?

---

## Q15

Apa yang terjadi jika:

order sudah filled

tetapi websocket tidak menerima event?

---

# SECTION 4

RECONCILIATION

## Q16

Bagaimana mendeteksi mismatch posisi?

---

## Q17

Bagaimana mendeteksi mismatch saldo?

---

## Q18

Apa yang dilakukan jika mismatch ditemukan?

---

## Q19

Apakah trading langsung dihentikan?

Mengapa?

---

## Q20

Bagaimana recovery dilakukan?

---

# SECTION 5

PORTFOLIO

## Q21

Bagaimana equity dihitung?

---

## Q22

Bagaimana unrealized pnl dihitung?

---

## Q23

Bagaimana IDR dan USDT digabungkan menjadi satu equity?

---

## Q24

Bagaimana jika harga USDT/IDR berubah drastis?

---

## Q25

Apakah reserve capital benar-benar terlindungi?

Bagaimana?

---

# SECTION 6

PAPER TRADING

## Q26

Apa perbedaan terbesar antara paper dan live?

---

## Q27

Apa yang tidak dapat diuji oleh paper trading?

---

## Q28

Mengapa paper profit tidak menjamin live profit?

---

## Q29

Apa syarat kelulusan paper trading?

---

## Q30

Apa yang membuat paper trading dianggap gagal?

---

# SECTION 7

PROFITABILITY

## Q31

Berapa fee efektif Binance?

---

## Q32

Berapa fee efektif Indodax?

---

## Q33

Berapa minimum profit yang diperlukan agar tidak kalah fee?

---

## Q34

Apakah target TP 5% realistis?

Jelaskan.

---

## Q35

Apakah target TP harus dinamis?

Mengapa?

---

# SECTION 8

SCALABILITY

## Q36

Jika modal naik menjadi:

100 juta

apa yang berubah?

---

## Q37

Jika modal naik menjadi:

1 miliar

apa yang rusak?

---

## Q38

Apakah scanner saat ini masih memadai?

---

## Q39

Apakah execution masih aman?

---

## Q40

Apa bottleneck pertama?

---

# SECTION 9

ARCHITECTURE

## Q41

Mengapa tidak menggunakan microservices?

---

## Q42

Mengapa tidak menggunakan Redis?

---

## Q43

Mengapa tidak menggunakan Kafka?

---

## Q44

Mengapa tidak menggunakan React?

---

## Q45

Kapan keputusan tersebut harus direvisi?

---

# SECTION 10

GO LIVE REVIEW

## Q46

Apa alasan terbesar untuk TIDAK go live?

---

## Q47

Apa risiko terbesar kehilangan uang?

---

## Q48

Apa komponen paling berbahaya?

---

## Q49

Apa komponen yang paling mungkin gagal?

---

## Q50

Jika ini uang pribadi Anda.

Apakah Anda berani menjalankan:

Rp10.000.000

hari ini?

Jika tidak, apa yang masih kurang?

---

# FINAL QUESTION

Tuliskan:

10 alasan mengapa AOH bisa gagal.

Dan:

10 alasan mengapa AOH bisa berhasil.

Jawaban harus spesifik.

Tidak boleh generik.

```
```

# AOH_MASTER_PLAN.md

## Adaptive Opportunity Hunter (AOH)

### Version

1.0

### Status

Master Source of Truth

---

# TABLE OF CONTENTS

1. Executive Summary
2. Business Goals
3. Financial Targets
4. Non Goals
5. Core Philosophy
6. Exchange Support
7. Technology Stack
8. High Level Architecture
9. Trading Engine
10. Market Scanner
11. Feature Engine
12. Ranking Engine
13. Strategy Engine
14. Risk Management
15. Execution Engine
16. Portfolio Management
17. Trading Rules
18. Market Regime Engine
19. Position Sizing
20. Drawdown Control
21. Circuit Breaker
22. Exchange Health Monitor
23. Reconciliation Engine
24. Database Design
25. API Specification
26. Web Portal
27. Project Structure
28. TypeScript Standards
29. Claude Engineering Rules
30. Development Roadmap
31. Tasks T001-T072
32. Deployment
33. Paper Trading Plan
34. Dry Live Plan
35. Capital Scaling Plan
36. Go Live Checklist
37. Strategy Challenge Questions
38. Design Review Questions
39. Architecture Review Questions
40. Risk Review Questions
41. Final Go-Live Questions
42. Recommended Strategy
43. Research References
44. Success Criteria
45. Future Roadmap

---

# EXECUTIVE SUMMARY

AOH adalah trading engine untuk Binance Spot dan Indodax Spot yang berfokus pada:

* Protect Capital
* Consistent Return
* Risk Control
* Survivability

Target utama:

* Return > Deposito
* Profit > Biaya VPS
* Drawdown < 5%
* Stabil 90 Hari

---

# MOST IMPORTANT ARCHITECTURE CHANGE

Jangan gunakan:

Scanner
↓
Ranking
↓
Trade

Gunakan:

Scanner
↓
Feature Engine
↓
Market Regime Engine
↓
Strategy Engine
↓
Ranking Engine
↓
Risk Manager
↓
Execution

Alasan:

Ranking hanya mengukur kualitas market.

Strategy mengukur alasan entry.

---

# RECOMMENDED V1 STRATEGY

## Core Strategy

Momentum Breakout

*

Relative Strength

*

Liquidity Filter

*

Risk Filter

---

## Entry Conditions

Volume Spike

> = 2x Average

AND

Break High 1H atau 4H

AND

Positive Relative Strength

AND

Safety >= 60

AND

Confidence >= 60

AND

Final Score >= 70

---

## Exit Conditions

Dynamic Take Profit

1% - 3%

---

Stop Loss

1.5% - 2%

---

Hard Timeout

24 Jam

---

# POSITION SIZING

Jangan hanya menggunakan score.

Gunakan:

Risk Per Trade

0.5% Equity

Contoh:

Modal:
10.000.000

Risk:
50.000

Stop Loss:
2%

Position:
2.500.000

---

# MARKET REGIME ENGINE

States:

BULL

BEAR

SIDEWAYS

---

Rules:

Momentum

Allowed:
BULL

---

Relative Strength

Allowed:
BULL
SIDEWAYS

---

Aggressive Trading

Forbidden:
BEAR

---

# DRAWDOWN CONTROL

DD > 5%

↓

Reduce Position Size

---

DD > 10%

↓

Paper Mode

---

# CIRCUIT BREAKER

Trigger:

5 Consecutive Losses

OR

Exchange Offline

OR

Reconciliation Failure

OR

Daily Stop Loss Hit

---

Action:

Pause Trading

Send Alert

Require Manual Resume

---

# METRICS TO TRACK

Profit Factor

Target:

> 1.5

---

Expectancy

Target:

Positive

Formula:

(WinRate × AvgWin)

*

(LossRate × AvgLoss)

---

Max Drawdown

Target:

< 5%

---

# CLAUDE CHALLENGE QUESTIONS

## Trading Edge

1. Apa edge utama sistem?
2. Mengapa harga akan bergerak setelah entry?
3. Apakah score mengukur market quality atau future return?
4. Apa bukti statistik edge?
5. Apa asumsi yang belum dibuktikan?

---

## Strategy Review

6. Momentum vs Relative Strength?
7. Momentum vs Mean Reversion?
8. Momentum vs Orderbook Imbalance?
9. Strategi terbaik untuk modal 10 juta?
10. Mengapa?

---

## Risk Review

11. Apa yang terjadi saat flash crash?
12. Apa yang terjadi jika stop loss gagal?
13. Apa yang terjadi jika exchange offline?
14. Apa risiko terbesar kehilangan uang?
15. Apa risiko terbesar kehilangan seluruh modal?

---

## Architecture Review

16. Apa race condition terbesar?
17. Apa bottleneck pertama?
18. Apa bug paling berbahaya?
19. Apa yang rusak jika modal 100 juta?
20. Apa kelemahan terbesar arsitektur?

---

## Go Live Review

21. Mengapa tidak boleh go-live sekarang?
22. Kapan paper trading dianggap lulus?
23. Kapan dry-live dianggap lulus?
24. Apakah 7 hari paper trading cukup?
25. Kapan modal boleh dinaikkan?

---

## Final Question

Jika ini uang pribadi Anda.

Apakah Anda akan menjalankan sistem ini dengan modal 10 juta hari ini?

Jika tidak:

Apa yang masih kurang?

---

Tuliskan:

10 alasan sistem bisa gagal.

dan

10 alasan sistem bisa berhasil.

---

# REFERENCES

## Exchange APIs

Binance Spot API

https://developers.binance.com/docs/binance-spot-api-docs

Binance Websocket

https://developers.binance.com/docs/binance-spot-api-docs/web-socket-streams

Indodax API

https://github.com/btcid/indodax-official-api-docs

---

## Trading

Ernest Chan

* Algorithmic Trading
* Quantitative Trading

Robert Carver

* Systematic Trading

Van K. Tharp

* Trade Your Way To Financial Freedom

Gary Antonacci

* Dual Momentum Investing

Larry Harris

* Trading And Exchanges

---

## Research Papers

Jegadeesh & Titman (1993)

Returns to Buying Winners and Selling Losers

---

Moskowitz (2012)

Time Series Momentum

---

## Software

TypeScript

https://www.typescriptlang.org/docs/

Fastify

https://fastify.dev

PostgreSQL

https://www.postgresql.org/docs/

Drizzle ORM

https://orm.drizzle.team

Zod

https://zod.dev

---

# FINAL PRINCIPLE

Good Software

≠

Good Trading System

---

Good Trading System

=

Edge

*

Risk Management

*

Execution

*

Discipline

*

Survivability

---

# FINAL MOTTO

Survive First.

Profit Second.

Scale Last.

```
```

# EDGE_SPEC.md

## Adaptive Opportunity Hunter (AOH)

Version: 1.0

Status: Most Important Document

Priority: Critical

---

# PURPOSE

Dokumen ini mendefinisikan:

> Mengapa sistem menghasilkan profit.

Bukan:

* Architecture
* Database
* API
* Deployment

Tetapi:

* Edge
* Alpha
* Signal

Jika dokumen ini gagal.

Maka seluruh sistem gagal.

---

# FUNDAMENTAL QUESTION

Sebelum melakukan trade.

Sistem harus mampu menjawab:

> Mengapa trade ini memiliki probabilitas profit lebih tinggi dibanding random entry?

Jika tidak bisa menjawab.

Trade tidak boleh dilakukan.

---

# WHAT IS NOT AN EDGE

Berikut bukan edge.

---

## Good Software

Bukan edge.

---

## Fast API

Bukan edge.

---

## Beautiful Dashboard

Bukan edge.

---

## High Liquidity

Bukan edge.

---

## Good Spread

Bukan edge.

---

## High Volume

Bukan edge.

---

Semua itu hanya:

Market Quality Filter

---

# WHAT IS AN EDGE

Edge adalah:

Ketidakefisienan market yang dapat dieksploitasi secara konsisten.

---

Contoh:

Momentum

---

Relative Strength

---

Volume Expansion

---

Orderflow Imbalance

---

Behavioral Bias

---

# AOH V1 EDGE

Recommended:

Momentum

*

Relative Strength

*

Liquidity Filter

---

Reason:

Simple

Testable

Scalable

Works on Binance

Works on Indodax

---

# SIGNAL LAYER

AOH harus memiliki dua layer.

---

Layer 1

Market Quality

---

Layer 2

Alpha Signal

---

Current State

Market Quality

sudah kuat.

---

Alpha Signal

masih perlu diperkuat.

---

# MARKET QUALITY FILTER

Tujuan:

Membuang market jelek.

---

Filters:

Spread

Liquidity

Volume

Depth

Safety

Confidence

---

Output:

Eligible

atau

Rejected

---

# ALPHA SIGNAL

Tujuan:

Menentukan:

KENAPA BELI SEKARANG?

---

# RECOMMENDED STRATEGY V1

Momentum Breakout

*

Relative Strength

---

# MOMENTUM BREAKOUT

## Hypothesis

Aset yang:

* menunjukkan momentum
* didukung volume
* didukung likuiditas

cenderung melanjutkan pergerakan dalam jangka pendek.

---

# ENTRY CONDITIONS

Volume Spike

> = 2x

average volume

---

Break High

1H

atau

4H

---

Relative Strength Positive

---

Liquidity Healthy

---

Safety >= 60

---

Confidence >= 60

---

Final Score >= 70

---

# REJECT CONDITIONS

Volume tidak meningkat

---

Breakout gagal

---

Liquidity buruk

---

Spread terlalu besar

---

Safety < 60

---

Confidence < 60

---

# RELATIVE STRENGTH

## Hypothesis

Aset yang lebih kuat dari market.

Cenderung tetap lebih kuat.

---

# CALCULATION

Example

BTC

+1%

---

SOL

+4%

---

Relative Strength

+3%

---

Positive

---

Eligible

---

# ORDERBOOK IMBALANCE

Optional Confirmation

---

Formula

Bid Depth

/

Ask Depth

---

Example

Bid

10 juta

---

Ask

4 juta

---

Imbalance

2.5

---

Bullish

---

Use as:

Confirmation

Not Primary Signal

---

# MARKET REGIME ENGINE

Mandatory

---

States

BULL

BEAR

SIDEWAYS

---

# BULL

Momentum

Allowed

---

Relative Strength

Allowed

---

Aggressive Mode

Allowed

---

# SIDEWAYS

Momentum

Reduce Size

---

Relative Strength

Allowed

---

# BEAR

Momentum

Disabled

---

Aggressive Trading

Disabled

---

Risk Reduced

---

# EXPECTANCY

Most Important Metric

---

Formula

Expectancy

=

(WinRate × AvgWin)

*

(LossRate × AvgLoss)

---

Example

Win Rate

40%

---

Average Win

3R

---

Loss Rate

60%

---

Average Loss

1R

---

Expectancy

Positive

---

Profitable

---

# PROFIT FACTOR

Formula

Gross Profit

/

Gross Loss

---

Target

> 1.5

---

Excellent

> 2.0

---

# RISK MODEL

Risk Per Trade

0.5%

of equity

---

Example

Equity

10 juta

---

Max Risk

50 ribu

---

Stop Loss

2%

---

Position Size

2.5 juta

---

# STOP LOSS

Default

1.5% - 2%

---

Hard Stop

Mandatory

---

No Averaging Down

---

No Martingale

---

# TAKE PROFIT

Dynamic

---

Target

1% - 3%

---

Depends on

* volatility
* liquidity
* momentum

---

# DRAWDOWN MODEL

Drawdown > 5%

↓

Reduce Size

---

Drawdown > 10%

↓

Paper Mode

---

Drawdown > 15%

↓

Kill Switch

---

# CIRCUIT BREAKER

Trigger

5 Consecutive Losses

---

Exchange Offline

---

Reconciliation Failure

---

Daily Stop Loss Hit

---

Action

Pause Trading

---

Send Alert

---

Manual Review

---

# DATA REQUIRED

For Every Trade

Store:

Entry Reason

---

Exit Reason

---

Market Regime

---

Score

---

Confidence

---

PnL

---

Duration

---

# POST TRADE REVIEW

Every Trade Must Answer

Why Enter?

---

Why Exit?

---

What Worked?

---

What Failed?

---

# VALIDATION PLAN

Phase 1

Paper Trading

7 Days

---

Goals

Validate Logic

Validate Signals

Validate Risk

---

# Phase 2

Dry Live

500K

7 Days

---

Goals

Validate Real Execution

Validate Fee Model

Validate Slippage

---

# Phase 3

Small Live

2M

30 Days

---

Goals

Positive Expectancy

Positive Profit Factor

Controlled Drawdown

---

# QUESTIONS CLAUDE MUST ANSWER

1. What is the edge?

2. Why should price move after entry?

3. What evidence supports this?

4. What assumptions remain unproven?

5. What market conditions invalidate this strategy?

6. What causes false signals?

7. How can this strategy fail?

8. Why is this better than random entry?

9. Why is this better than buy and hold?

10. Would you trust your own money with it?

---

# GO LIVE REQUIREMENTS

Do NOT Go Live Until:

Positive Expectancy

AND

Profit Factor > 1.5

AND

Drawdown < 5%

AND

Paper Trading Passed

AND

Dry Live Passed

AND

No Critical Bugs

---

# FINAL PRINCIPLE

AOH does not exist to trade.

AOH exists to find statistically favorable opportunities.

If no opportunity exists.

Do nothing.

---

# FINAL MOTTO

Trade Less.

Trade Better.

Protect Capital.

Compound Slowly.

```
```
