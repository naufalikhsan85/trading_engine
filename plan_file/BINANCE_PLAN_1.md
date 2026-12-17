# Binance Market-Making Bot — Project Brief (untuk Claude Code)

> **Tujuan dokumen:** Brief teknis untuk dieksekusi oleh Claude Code. Berisi konteks, arsitektur, resource, library/repo konkret, skill yang diperlukan, dan task breakdown yang bisa langsung dikerjakan.
>
> **Proyek:** Bot trading **maker-only** (market making / grid) untuk **Binance Spot**, ditulis **TypeScript**, dijalankan via **Docker**. Modal target Rp 10–20 juta (≈ $600–1200). ML ditanam belakangan untuk optimasi parameter, bukan prediksi harga.
>
> **Prinsip non-negosiasi:** validasi via Testnet → live kecil → scale bertahap. Bukan "cepat kaya". Minggu minus itu normal.
>
> **Versi:** Final. Target VPS: 2 core / 4 GB (cukup; lihat §16). Mencakup arsitektur, library, skill, task breakdown, monitoring, dan optimasi resource.

---

## 0. Cara Claude Code Memakai Dokumen Ini

1. Baca seluruh brief sebelum mulai coding.
2. Kerjakan per **Task** di §9 secara berurutan (ada dependency).
3. Setiap task: tulis kode → typecheck → test kecil → commit.
4. **Selalu mulai di Testnet** (`testnet.binance.vision`). Jangan pernah hardcode mainnet.
5. Gunakan skill di §8 bila tersedia.

---

## 1. Keputusan Strategis

| Aspek | Keputusan | Alasan |
|---|---|---|
| **Exchange** | Binance Spot | Fee maker rendah, likuiditas dalam, API kelas industri, data kaya untuk ML |
| **Strategi** | Maker-only grid / market making | Taker fee membunuh scalping; maker menangkap spread |
| **Eksekusi** | Limit order, flag `LIMIT_MAKER` (post-only) | Dijamin maker, ditolak jika akan jadi taker |
| **Bahasa** | TypeScript (Node 20+ LTS) | I/O-bound; type-safety cegah bug fatal harga/qty |
| **Deployment** | Docker + docker-compose | Reproducible di Ubuntu cloud |
| **Validasi** | Binance Spot **Testnet** | Eksekusi nyata tanpa risiko uang |
| **Quote currency** | USDT (mis. BTCUSDT, SOLUSDT) | Likuiditas & spread terbaik |

### Realita Biaya (Binance Spot, maker)
```
Maker fee dasar : 0.10%   (0.075% jika bayar pakai BNB)
Round-trip      : ≈ 0.20% (0.15% dgn BNB)
```
➡️ Jauh lebih murah dari Indodax (~0.46% round-trip). Grid spacing minimal aman: **0.3%** (atau 0.25% dgn BNB). Default dipasang 0.4% untuk buffer.

> ⚠️ **Catatan akses Indonesia:** Binance global = wilayah abu-abu regulasi di ID. Akses legal lokal lewat **Tokocrypto** (anak usaha Binance, lisensi PFAK/OJK). Untuk *belajar & testnet* ini tidak relevan. Untuk *live dengan uang riil*, pertimbangkan implikasi pajak/withdraw — ditandai di §11.

---

## 2. Resource Resmi Binance (rujukan utama)

| Resource | URL | Kegunaan |
|---|---|---|
| **Spot API Docs** | https://developers.binance.com/docs/binance-spot-api-docs | Rujukan endpoint REST & WS |
| **Spot API Docs (repo)** | https://github.com/binance/binance-spot-api-docs | Changelog, OpenAPI YAML, Postman |
| **Spot Testnet** | https://testnet.binance.vision | Paper trade eksekusi nyata (`/api/*` only) |
| **API announcements** | https://t.me/binance_api_announcements | Notifikasi breaking change |
| **Skills Hub** | https://github.com/binance/binance-skills-hub | Skill resmi untuk AI agent (Claude Code compatible) |

**Karakteristik teknis penting:**
- Testnet hanya dukung endpoint `/api/*` (spot), bukan `/sapi/*`.
- Auth: HMAC-SHA256, atau RSA / **Ed25519** (Ed25519 wajib untuk WS API login).
- WebSocket auto-disconnect terjadwal tiap 24 jam → wajib handle reconnect + listenKey refresh.
- Ada `LIMIT_MAKER` order type = post-only (ditolak jika langsung match).

---

## 3. Library & Repo (TypeScript)

### Pilihan SDK Binance — REKOMENDASI: `tiagosiebler/binance`

| Library | npm | Status | Catatan |
|---|---|---|---|
| **`binance` (tiagosiebler)** ⭐ | `npm i binance` | Aktif, ~mingguan | **Pilihan utama.** Fully typed, e2e tested, dukung Spot/Margin/Futures, semua auth (HMAC/RSA/Ed25519), WS dgn auto-heartbeat + auto listenKey refresh, ESM+CJS |
| `@binance/connector-typescript` | `npm i @binance/connector-typescript` | Resmi Binance | Alternatif resmi, lebih "lightweight" tapi fitur WS management kurang otomatis |
| `node-binance-api` | `npm i node-binance-api` | Aktif, refactored TS | Alternatif, gaya API berbeda |

**Keputusan:** pakai **`tiagosiebler/binance`** karena WS management-nya (auto-reconnect, heartbeat, listenKey) menghemat banyak kode rawan-bug — repo: https://github.com/tiagosiebler/binance

### Dependency lengkap

```jsonc
{
  "dependencies": {
    "binance": "^3.5.5",          // SDK utama (tiagosiebler) — cek versi terbaru
    "decimal.js": "^10.4.3",      // WAJIB: presisi harga/qty, jangan pakai number
    "pg": "^8.13.1",              // PostgreSQL (state, fills, dataset ML)
    "zod": "^3.24.1",             // validasi config & response
    "pino": "^9.5.0"              // structured logging (cepat, JSON)
  },
  "devDependencies": {
    "typescript": "^5.7.2",
    "tsx": "^4.19.2",
    "@types/node": "^22.10.2",
    "@types/pg": "^8.11.10",
    "vitest": "^2.1.8"            // unit test
  }
}
```

### Untuk fase ML (Python, terpisah — §10)
```
scikit-learn   # regime detection (k-means), logistic regression
xgboost        # adaptive spacing, fill-probability (tahan overfit)
pandas, numpy  # data wrangling dari PostgreSQL
psycopg2       # baca dataset dari PostgreSQL
onnxruntime    # (opsional) export model → dibaca bot TS via onnxruntime-node
```

---

## 4. Skill yang Diperlukan (Claude Code)

### A. Skill resmi Binance (dari Skills Hub)
Dari **binance-skills-hub** (https://github.com/binance/binance-skills-hub) — security-reviewed, kompatibel Claude Code. Berguna untuk eksplorasi/riset manual, bukan untuk ditanam di bot produksi:

| Skill | Fungsi | Pakai untuk |
|---|---|---|
| `binance/binance` (binance-cli) | Spot/Futures/Convert via CLI, perlu auth | Cek akun, uji order manual cepat saat dev |
| `binance/crypto-market-rank` | Ranking pasar, trending, smart money | Riset pemilihan pair |
| `query-token-audit` | Audit keamanan token | (jika nanti eksplor pair baru) |

> Cara pasang: clone repo, ikuti SKILL.md tiap folder. Set kredensial via env / `.openclaw/secrets.env`. **Gunakan API key testnet/read-only untuk eksplorasi.**

### B. Skill internal proyek (dibuat sendiri untuk Claude Code)
Buat folder `.claude/skills/` di repo dengan SKILL.md berikut agar Claude Code konsisten:

1. **`binance-mm-conventions`** — aturan wajib proyek: selalu `Decimal`, selalu `LIMIT_MAKER`, selalu testnet-first, idempotency via `newClientOrderId`, format logging.
2. **`exchange-adapter-pattern`** — cara implement interface `Exchange` agar bisa swap exchange.
3. **`ml-data-schema`** — skema tabel & fitur yang harus direkam tiap event (lihat §10), supaya tiap fitur baru tetap menabung data ML.

---

## 5. Arsitektur Sistem

```
┌──────────────────────────────────────────────────┐
│  Docker (Ubuntu Cloud)                             │
│                                                    │
│  ┌───────────────┐  WS streams (combined)          │
│  │ Market Stream │◄── bookTicker, depth, trades     │
│  │ (binance SDK) │     auto-reconnect + heartbeat    │
│  └──────┬────────┘                                  │
│         ▼                                           │
│  ┌───────────────┐   marketScanner                  │
│  │ Strategy      │   (ranking pair by vol×spread)   │
│  │ Engine (grid) │                                  │
│  └──────┬────────┘                                  │
│         ▼                                           │
│  ┌───────────────┐  REST (HMAC-SHA256)              │
│  │ Order Manager │──► newOrder LIMIT_MAKER / cancel │
│  │               │◄── User Data Stream (executionRpt)│
│  └──────┬────────┘     listenKey auto-refresh        │
│         ▼                                           │
│  ┌───────────────┐                                  │
│  │ Risk Manager  │  inventory cap, kill switch       │
│  └──────┬────────┘                                  │
│         ▼                                           │
│  PostgreSQL (orders, fills, cycles, ml_dataset)    │
│  + pino logs + Telegram alert                       │
└──────────────────────────────────────────────────┘
```

**Catatan Binance-spesifik:**
- Tidak ada "Deadman Switch" seperti Indodax. Gunakan **`LIMIT_MAKER` + cancel-on-shutdown** + opsi **OCO** untuk proteksi. Auto-cancel saat disconnect ditangani di level aplikasi (graceful shutdown + monitor WS).
- **User Data Stream** (via listenKey) = sumber real-time status order (`executionReport`), lebih cepat & hemat dari polling REST.

---

## 6. Struktur Project

```
binance-mm-bot/
├── BINANCE_PLAN.md            ← dokumen ini
├── package.json
├── tsconfig.json
├── Dockerfile                 ← multi-stage
├── docker-compose.yml         ← bot + postgres
├── .dockerignore
├── .env.example               ← TESTNET + MAINNET keys terpisah
├── .claude/
│   └── skills/                ← skill internal (§4B)
│       ├── binance-mm-conventions/SKILL.md
│       ├── exchange-adapter-pattern/SKILL.md
│       └── ml-data-schema/SKILL.md
├── sql/
│   └── init.sql               ← skema tabel
├── ml/                        ← training Python (fase belakangan)
│   ├── train_regime.py
│   ├── train_spacing.py
│   └── requirements.txt
└── src/
    ├── config.ts              ← env + zod (TESTNET flag)
    ├── types.ts               ← domain types + fee const + Decimal setup
    ├── logger.ts              ← pino
    ├── main.ts                ← entrypoint + graceful shutdown
    ├── exchange/
    │   ├── Exchange.ts        ← INTERFACE (abstraksi, agar bisa swap)
    │   ├── BinanceExchange.ts ← implementasi Binance (SDK tiagosiebler)
    │   ├── marketStream.ts    ← WS: bookTicker/depth/trade
    │   ├── userDataStream.ts  ← WS: executionReport (listenKey)
    │   └── marketScanner.ts   ← ranking pair (vol × spread × volatilitas)
    ├── strategy/
    │   ├── gridEngine.ts      ← grid logic (LIMIT_MAKER)
    │   └── riskManager.ts     ← inventory cap, drawdown stop, kill switch
    └── core/
        ├── orderManager.ts    ← place/cancel/reconcile, idempotency
        └── ledger.ts          ← fills → PnL → ml_dataset (PostgreSQL)
```

**Prinsip arsitektur kunci:** `exchange/Exchange.ts` adalah **interface**. Bot "otak"-nya (strategy/core) hanya bergantung pada interface ini, bukan Binance langsung. Jadi pindah/tambah exchange (mis. Tokocrypto, atau balik ke Indodax) cukup tulis adapter baru.

---

## 7. Spesifikasi Komponen

### 7.1 `exchange/Exchange.ts` — Interface ⭐
```typescript
interface Exchange {
  getBalances(): Promise<Balance[]>;
  getSymbolFilters(symbol: string): Promise<SymbolFilters>; // tickSize, stepSize, minNotional
  placeMakerOrder(intent: OrderIntent): Promise<ExchangeOrder>;
  cancelOrder(symbol: string, clientOrderId: string): Promise<void>;
  cancelAllOrders(symbol: string): Promise<void>;
  getOpenOrders(symbol: string): Promise<ExchangeOrder[]>;
  // streams
  subscribeMarket(symbols: string[], cb: MarketCb): Promise<void>;
  subscribeUserData(cb: ExecutionCb): Promise<void>;
}
```

### 7.2 `exchange/BinanceExchange.ts`
- Pakai `MainClient` + `WebsocketClient` dari `binance` SDK.
- **WAJIB** patuhi filter symbol: `tickSize` (harga), `stepSize` (qty), `minNotional`. Bulatkan harga/qty sesuai filter sebelum kirim — sumber error #1 di Binance.
- Order: `newOrder` dengan `type: 'LIMIT_MAKER'`.
- Idempotency: set `newClientOrderId`.
- Handle weight-based rate limit (header `X-MBX-USED-WEIGHT`), backoff saat mendekati limit.

### 7.3 `exchange/marketStream.ts`
- Subscribe combined stream: `<symbol>@bookTicker` (best bid/ask realtime), `<symbol>@depth`, `<symbol>@trade`.
- SDK tiagosiebler handle reconnect + heartbeat otomatis.

### 7.4 `exchange/userDataStream.ts`
- listenKey via REST, di-refresh < 60 menit (SDK bisa otomatis).
- Event `executionReport` → update OrderManager realtime.

### 7.5 `exchange/marketScanner.ts`
- REST `24hr ticker` (semua symbol) untuk screening berkala.
- Skor = volume(normalisasi) × spread × volatilitas − penalti_kompetisi.
- Output ranking → log ke PostgreSQL (`scanner_scores`).

### 7.6 `strategy/gridEngine.ts`
- Hitung level grid dari mid-price ± (spacing × n), semua `LIMIT_MAKER`.
- Re-place level yang ke-fill. Skew quote berdasarkan inventory (kurangi adverse selection).

### 7.7 `strategy/riskManager.ts`
- Hard cap inventory (`MAX_INVENTORY_QUOTE`).
- Drawdown stop → kill switch (cancel all + halt).
- Cek saldo & minNotional sebelum place.

### 7.8 `core/orderManager.ts`
- Single source of truth status order; rekonsiliasi lokal vs exchange.
- Retry idempoten via `newClientOrderId`.

### 7.9 `core/ledger.ts`
- Setiap fill → catat ke `fills`, hitung `cycles` (buy↔sell), tulis fitur ke `ml_dataset`.

---

## 8. Konfigurasi & Keamanan

- `.env` pisahkan **TESTNET** dan **MAINNET** keys. Default `USE_TESTNET=true`.
- API key permission: **enable Spot trading, DISABLE withdrawal**, set IP whitelist ke IP cloud.
- Secret via env / Docker secrets — jangan commit. `.env` di `.gitignore`.
- Non-root user di container. `restart: unless-stopped` + healthcheck.
- Graceful shutdown (SIGTERM): cancel semua open order → close WS → exit.
- Telegram alert: fill, error, kill switch, drawdown.

---

## 9. Task Breakdown (urutan eksekusi Claude Code)

| Task | Deliverable | Depends |
|---|---|---|
| **T0** | Scaffold: package.json, tsconfig, .env.example, struktur folder, skill internal (§4B) | — |
| **T1** | `types.ts` + `config.ts` (zod, testnet flag) + `logger.ts` | T0 |
| **T2** | `Exchange.ts` interface + `BinanceExchange.ts` (REST: balance, filters, place/cancel) — **test di testnet** | T1 |
| **T3** | `sql/init.sql` + koneksi `pg` + `ledger.ts` skeleton (skema ML-ready sejak awal) | T1 |
| **T4** | Dockerfile + docker-compose (bot + postgres) — jalankan stack lokal | T0 |
| **T5** | `marketStream.ts` (bookTicker/depth) | T2 |
| **T6** | `userDataStream.ts` (executionReport) + `orderManager.ts` (reconcile, idempotency) | T2, T5 |
| **T7** | `marketScanner.ts` (ranking pair) | T5 |
| **T8** | `gridEngine.ts` + `riskManager.ts` — mode `DRY_RUN`/testnet | T6 |
| **T9** | `ledger.ts` lengkap: fills → cycles → ml_dataset + Telegram alert | T6, T3 |
| **T10** | Paper trade di testnet (jalankan beberapa hari), kumpulkan dataset, evaluasi PnL | T8, T9 |
| **T11** | (Setelah data cukup) ML Python: regime detection → export → integrasi sebagai advisor | T10 |

**Mulai dari T0 → T1 → T2.** T2 (BinanceExchange + test testnet) adalah validasi paling kritis: kalau place/cancel order di testnet jalan, fondasi aman.

---

## 10. Skema Data ML-Ready (dirancang sejak T3)

### Tabel
```
orders          ← clientOrderId, symbol, side, price, qty, type, status, ts_created, ts_updated
fills            ← orderId, symbol, side, price, qty, commission, commissionAsset, isMaker, ts
cycles           ← entry_fill, exit_fill, gross_pnl, net_pnl, holding_time_ms, symbol
market_snapshots ← symbol, best_bid, best_ask, spread, mid, vol_24h, ts
scanner_scores   ← symbol, score, comp_volume, comp_spread, comp_volatility, rank, ts
ml_dataset       ← fitur + label per event (di bawah)
```

### Fitur untuk ML (rekam tiap order/cycle)
| Fitur | Sumber | Untuk model |
|---|---|---|
| `spread_at_quote` | bookTicker saat place | adaptive spacing |
| `volatility_5m/15m/60m` | rolling std mid | regime, spacing |
| `volume_recent` | rolling dari @trade | fill-probability |
| `orderbook_imbalance` | (bidVol−askVol)/total dari @depth | arah jangka pendek |
| `time_to_fill_ms` | place→fill | fill-probability |
| `did_fill` (label) | ke-fill dalam window? | fill-probability |
| `inventory_at_event` | posisi saat itu | regime, risk |
| `holding_time_ms` | sampai exit | regime |
| `net_pnl_cycle` (label) | hasil cycle | evaluasi |
| `trend_slope_short` | slope mid window pendek | regime detection |

> Prinsip: rekam **konteks pasar + hasil keputusan**, bukan cuma harga.

---

## 11. Fase ML — Realistis (T11, jangan dipercepat)

**Filosofi:** ML mengoptimalkan **parameter operasional yang kamu kontrol**, BUKAN prediksi arah harga.

**Prasyarat (jangan dilanggar):**
- [ ] Paper trade testnet jalan, strategi grid dasar net ≥ impas
- [ ] Dataset ribuan sampel cycle/event (bukan puluhan)
- [ ] Strategi non-ML terbukti tidak rugi

**Model (urut prioritas):**
1. **Regime Detection** (unsupervised, k-means/HMM) ⭐ — ranging vs trending. Manfaat terbesar: lindungi modal dari inventory nyangkut. Saat trending terdeteksi → grid mundur/stop.
2. **Adaptive Spacing** (XGBoost regresi) — spacing optimal dari volatilitas. Grid melebar saat bergejolak.
3. **Fill-Probability** (klasifikasi) — alokasi modal cerdas.

**Integrasi:** train offline di Python dari PostgreSQL → export (ONNX/JSON) → bot TS baca sebagai **advisor** (keputusan akhir tetap lewat riskManager). Hindari deep-learning prediksi harga (overfit, non-stationary).

---

## 12. Penambahan Modal Bertahap (WAJIB)

| Tahap | Modal | Tujuan | Lanjut jika |
|---|---|---|---|
| Testnet | $0 (fake) | Validasi logika & eksekusi | Stabil 1–2 minggu, no bug fatal |
| Live kecil | ~$50–100 | Eksekusi nyata, slippage/fee riil | Net ≥ impas |
| Naik | ~$300 | Edge bertahan di size lebih besar | Konsisten beberapa minggu |
| Penuh | $600–1000 | Operasional | tetap sisakan buffer |

- Jangan taruh seluruh modal di satu exchange. Withdraw profit berkala.
- **Live dengan uang riil dari Indonesia:** pertimbangkan jalur legal (Tokocrypto) + implikasi pajak crypto ID (final 0.1% + PPN). Konsultasikan ke ahli pajak untuk operasi serius — ini bukan nasihat hukum/pajak.

---

## 13. Target Realistis

- Edge MM tipis. Dengan fee Binance ~0.20% round-trip & spacing 0.4%, margin bersih per cycle ≈ 0.2%.
- Range realistis bot maker kecil yang sehat: ~0–2%/minggu, **minggu minus normal**.
- Bulan awal kemungkinan net nol/rugi kecil = biaya belajar.
- Jika ternyata edge negatif (mungkin), itu temuan berharga dengan modal kecil — nilai utamanya tetap: sistem trading + pipeline data + skill rekayasa.

---

## 14. Monitoring & Observability

Tiga lapis, masing-masing beda tujuan:

| Lapis | Tujuan | Tool | Wajib sejak |
|---|---|---|---|
| **Alert real-time** | Tahu segera saat gawat (crash, WS down, drawdown, kill switch) | **Telegram** (library, bukan container) | Hari 1 |
| **Metrics & dashboard** | Tren PnL, fill rate, inventory, latency, cycle/jam | **Prometheus + Grafana** | Paper trading |
| **Logs** | Forensik saat bermasalah | **pino → stdout** (`docker logs`) | Hari 1 |

**Sumber data dashboard:**
- **Performa trading** → Grafana baca langsung PostgreSQL (`cycles`, `fills`, `ml_dataset`) via datasource native. Tidak perlu duplikasi.
- **Kesehatan sistem** → bot expose `/metrics`, Prometheus scrape (interval 30s, bukan 1s).

**Metrik yang di-expose bot:** `bot_pnl_net`, `bot_fill_rate`, `bot_open_orders`, `bot_inventory_quote`, `bot_ws_connected` (0/1), `bot_order_latency_ms`, `bot_cycles_total`, `bot_errors_total`.

**Dashboard Grafana (2 panel set):**
1. *Trading* (dari Postgres): PnL kumulatif, fill rate, inventory over time, spread tertangkap, cycle/jam.
2. *Sistem* (dari Prometheus): WS status, order latency, error rate, CPU/RAM container.

---

## 15. Daftar Container & Pentahapan

| # | Container | Tahap | Catatan |
|---|---|---|---|
| 1 | **bot** | Inti | App TypeScript |
| 2 | **postgres** | Inti | State + dataset ML |
| 3 | **prometheus** | Monitoring | Scrape metrik sistem |
| 4 | **grafana** | Monitoring | Dashboard |
| 5 | **loki** | Live (opsional) | Agregasi log |
| 6 | **node-exporter** | Live (opsional) | Metrik host |

- **Telegram** = HTTP call dari bot, BUKAN container.
- **ML training** = script Python ad-hoc, BUKAN service. Jalankan **di mesin lokal**, bukan VPS (lihat §16).

**Docker Compose profiles** — satu file, naik bertahap:
```bash
docker compose --profile core up -d                      # 2 container (dev/testnet)
docker compose --profile core --profile monitoring up -d  # 4 container (paper trading)
docker compose --profile core --profile monitoring --profile full up -d  # 6 (live)
```

---

## 16. Optimasi Resource untuk 2 core / 4 GB 🪶

Target: jalan nyaman di VPS kecil, sisakan headroom. Urut dari dampak terbesar.

### A. Pilihan arsitektur yang paling menghemat
1. **Mode hemat default = 2 container** (bot + postgres). Monitoring hanya saat dibutuhkan. Untuk dev & testnet awal, ini cukup — VPS nyaris idle.
2. **Training ML TIDAK di VPS.** Latih di laptop/lokal, upload hanya file model (kecil). Bot cuma *membaca* model → murah. Ini menghapus beban CPU terbesar.
3. **Ganti Prometheus+Grafana dengan alternatif ultra-ringan bila mau lebih hemat:**
   - **VictoriaMetrics** (single binary, jauh lebih hemat RAM dari Prometheus) sebagai pengganti Prometheus, atau
   - Cukup **Grafana + datasource PostgreSQL saja** (tanpa Prometheus sama sekali) — karena metrik trading terpenting sudah ada di Postgres. Metrik sistem bisa dicukupkan via `docker stats` / node-exporter ringan. Ini memangkas 1 container berat.
4. **Skip Loki.** Untuk solo, `docker logs` + `pino` ke file sudah cukup. Loki hanya kalau benar-benar mau log di Grafana.

### B. Tuning per container (resource limit di compose)
```yaml
# Contoh batas — cegah satu container mencekik lainnya
bot:        { mem_limit: 256m, cpus: 0.5 }
postgres:   { mem_limit: 512m, cpus: 0.75 }
prometheus: { mem_limit: 256m, cpus: 0.25 }   # atau ganti VictoriaMetrics
grafana:    { mem_limit: 256m, cpus: 0.25 }
```

### C. Tuning PostgreSQL (paling berdampak ke RAM)
- `shared_buffers = 128MB`, `work_mem = 8MB`, `max_connections = 20` (bot solo tak butuh banyak koneksi; pakai pool kecil).
- Pakai image `postgres:16-alpine` (lebih kecil).
- `VACUUM`/retensi berkala; data MM kecil, tapi `ml_dataset` & `market_snapshots` bisa numpuk → rotasi/partisi bulanan atau hapus snapshot lama.

### D. Tuning bot (Node)
- `node --max-old-space-size=192` agar heap tidak membengkak.
- Image `node:20-alpine` multi-stage, prod deps only.
- Batasi buffer in-memory market data (ring buffer kecil, jangan simpan semua tick di RAM — tulis ke Postgres).

### E. Tuning Prometheus (jika tetap dipakai)
- `--storage.tsdb.retention.time=7d` (jangan default 15d).
- Scrape interval 30s. Hanya scrape bot + node-exporter.

### F. Jaring pengaman OS
- **Tambah swap 2 GB** (`fallocate`) — murah, cegah OOM-kill mendadak.
- Image **Alpine** untuk semua yang bisa (postgres, node, grafana) — hemat disk & RAM.

### Estimasi RAM setelah optimasi
| Setup | Container | RAM terpakai (perkiraan) |
|---|---|---|
| **Hemat (dev/testnet)** | bot + postgres | ~350–500 MB |
| **Paper (Grafana+Postgres only)** | + grafana | ~550–750 MB |
| **Paper (full Prometheus)** | + prometheus + grafana | ~800 MB–1.2 GB |
| **Live (6 container)** | semua | ~1.0–1.5 GB |

➡️ **2 core / 4 GB cukup untuk semua tahap di atas dengan lega**, asalkan: (1) ML training tidak di VPS, (2) resource limit dipasang, (3) Postgres dituning. Untuk paling hemat, pakai jalur "Grafana + Postgres only" dan lewati Prometheus sampai benar-benar butuh metrik sistem detail.

> **Kapan perlu upgrade ke 8 GB?** Hanya jika: scale ke banyak pair sekaligus (>5), retensi metrik panjang, atau menjalankan training berkala di server. Untuk satu-dua pair, 4 GB tahan lama.

---



- Spot API docs: https://developers.binance.com/docs/binance-spot-api-docs
- Spot API repo (changelog/OpenAPI): https://github.com/binance/binance-spot-api-docs
- Testnet: https://testnet.binance.vision
- SDK utama: https://github.com/tiagosiebler/binance
- SDK resmi alt: https://github.com/binance/binance-connector-typescript
- Skills Hub: https://github.com/binance/binance-skills-hub
- API announcements: https://t.me/binance_api_announcements
