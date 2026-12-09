# AOH Implementation Plan — Evolusi dari `binance-mm-bot` (Plan 1) ke Adaptive Opportunity Hunter (Plan 2)

Versi: 1.0
Status: Draft untuk dieksekusi bertahap

---

## 0. Tujuan Dokumen

Dokumen ini mensintesis dua brief:

- **`plan_file/BINANCE_PLAN_1.md`** — brief untuk `binance-mm-bot`, sudah **diimplementasikan & live** di VPS (testnet, BTCUSDT, grid maker-only).
- **`plan_file/PLAN_2_gpt_discusion.txt`** — konsep **Adaptive Opportunity Hunter (AOH) v1.0**, hasil diskusi dengan GPT, multi-pair/multi-exchange opportunity hunter dengan capital allocator & tiered risk.

Keputusan yang sudah disepakati (lihat §1):

1. **Scope plan ini = full AOH roadmap** — semua komponen AOH (Opportunity Engine, Safety Engine, Capital Allocator, Position Manager, Execution Engine, Tiered Risk Manager, Kill Switch, skema DB baru) dispesifikasikan sekarang.
2. **Grid bot (Plan 1) menjadi salah satu "strategy" di dalam AOH** — bukan sistem terpisah. Risk Manager & akuntansi inventory bersifat **portfolio-wide** (lintas strategy), bukan per-bot.

Codebase existing (`e:\amm_project\binance-mm-bot\`) sudah punya fondasi yang **kuat dan reusable** — lihat §2. AOH dibangun sebagai **evolusi**, bukan rewrite total.

---

## 0.1 Update Keputusan: Multi-Exchange (Binance + Indodax) Sejak Awal

User sudah memasang **API key mainnet Indodax** (TAPI, HMAC-SHA512) dan memiliki modal riil di kedua exchange: **USDT di Binance**, **IDR di Indodax**. Keputusan: **`IndodaxExchange` adapter dibangun sejak awal, paralel** dengan komponen AOH lain — bukan ditunda ke Fase 9 seperti rencana semula.

Implikasi teknis utama (detail di §4.2b, §4.9, §4.11):

1. **Auth & transport berbeda total dari Binance** — Indodax = REST **TAPI** (HMAC-SHA512 + nonce, polling), tidak ada WebSocket publik yang reliable untuk book ticker/user data → `subscribeMarket`/`subscribeUserData` di `IndodaxExchange` diimplementasikan via **polling interval**, bukan push.
2. **Tidak ada flag post-only/`LIMIT_MAKER` setara** di Indodax — `roundOrder`/`placeMakerOrder` untuk Indodax harus cek order book sisi lawan sebelum kirim, dan mundur 1 tick kalau order akan langsung match (emulasi maker-only).
3. **Dua quote currency** (IDR vs USDT) → `TieredRiskManager.getTotalEquityQuote()` butuh kurs konversi (pair `usdtidr` di Indodax) agar exposure/drawdown portfolio-wide konsisten dalam satu denominasi.
4. **Fee & rate limit berbeda** → konfigurasi per-exchange (`feePenalty`, polling interval).
5. **Modal nyata (mainnet) di kedua sisi sejak awal** → `DRY_RUN` per-exchange tetap `true` sampai "QA" untuk Indodax selesai. Indodax **tidak punya testnet publik** — QA = DRY_RUN penuh dulu, baru order nyata dalam jumlah minimal (lihat §6).

---

## 1. Analisis Risiko & Profitabilitas — Plan 1 vs Plan 2

### Plan 1 (Grid maker-only, sudah live)

**Profitabilitas:**
- Edge tipis: round-trip fee Binance ≈ 0.20%, grid spacing 0.4% → margin bersih per cycle ≈ 0.2%.
- Target realistis menurut briefnya sendiri (§13): **0–2%/minggu**, minggu minus normal. Bulan pertama net ≈ 0.
- Profit hanya muncul dari spread capture di **satu pair** (BTCUSDT) — tidak peduli apakah BTCUSDT sedang jadi pair "terbaik" saat ini atau tidak.

**Risiko:**
- **Inventory risk pada trending market** — grid yang sudah jalan bisa terus terisi di sisi yang salah saat harga trending searah; `checkDrawdown()` adalah kill-switch satu-arah (sekali nyala, tidak reset otomatis).
- Risiko **konsentrasi**: 100% eksposur strategi ada di 1 symbol, 1 exchange.
- Tapi: sudah **battle-tested**, deployed, QA pass, resource footprint kecil (256MB bot + 512MB pg).

### Plan 2 / AOH (konsep, belum ada kode)

**Profitabilitas:**
- Filosofi "trade hanya saat ada edge" → menghindari periode buruk (yang menyumbang sebagian besar kerugian Plan 1 di pasar trending).
- Capital mengalir ke pair dengan **Final Score** (Opportunity × Safety) tertinggi → potensi lebih baik dari grid statis di 1 pair, **jika** scoring-nya valid.
- Target AOH sendiri (3–6%/bulan, drawdown <5%) **agresif** — realistisnya butuh waktu tuning yang lama untuk mendekati, dan formula scoring di brief masih "V1" (belum ada bobot/threshold konkret).

**Risiko:**
- **Risiko implementasi**: scope besar — Opportunity/Safety Engine, Capital Allocator, Position Manager (state machine), Execution Engine baru, Tiered Risk Manager, Kill Switch baru, 5 tabel DB baru. Ini bukan pekerjaan kecil.
- **Risiko model**: formula scoring belum tervalidasi dengan data nyata — berpotensi salah rank opportunity (chasing pump, dsb. — sudah diantisipasi sebagai "Safety Engine negative factor" tapi tetap perlu kalibrasi).
- **Risiko operasional**: multi-symbol scanning (universe lebih besar dari 1 pair) → lebih banyak REST/WS calls, lebih banyak posisi untuk dipantau/di-reconcile saat kill-switch.

### Rekomendasi Mitigasi (built into plan ini)

1. **Reuse maksimal** infrastruktur Plan 1 yang sudah proven (Exchange adapter, OrderManager, Ledger, Docker/`engine_dev` deploy) — lihat §2. Ini memotong sebagian besar risiko implementasi "infrastruktur dasar".
2. **Bangun observasional dulu** (Fase 3–4 di §5) sebelum execution engine baru menyentuh order — opportunity/safety scoring berjalan paralel dengan grid bot yang sudah live, tanpa menambah risiko modal.
3. **Grid bot tidak dimatikan** — ia menjadi `GridStrategy` di bawah Tiered Risk Manager yang sama, sehingga portfolio-wide exposure selalu konsisten sejak awal (sesuai keputusan §1).
4. **Paper trading (Fase 7 PLAN_2) tetap wajib** sebelum Capital Allocator/Execution Engine baru diberi modal nyata.

---

## 2. Apa yang Reuse vs Apa yang Baru

Berdasarkan eksplorasi codebase `binance-mm-bot/src/`:

| Modul existing | Status untuk AOH | Catatan |
|---|---|---|
| `types.ts` | **Extend** | Tambah `MarketSnapshot`, `Opportunity`, `SafetyScore`, `RankedOpportunity`, `Position`, `PositionStatus`, `Strategy` interface |
| `exchange/Exchange.ts` | **Extend** | Tambah `getOrderbookDepth()`; `getTickers24hr()` sudah ada, tambah field `tradeCount` |
| `exchange/BinanceExchange.ts` | **Reuse + extend** | Implementasi method baru di atas; pola WS/REST/Ed25519 tetap dipakai |
| `exchange/IndodaxExchange.ts` | **Baru (sejak awal)** | Implement `Exchange` interface via TAPI REST (HMAC-SHA512+nonce) + Public API; polling untuk market/user data, emulasi maker-only (§4.2b) |
| `exchange/marketScanner.ts` | **Rebuild → `OpportunityScanner`** | Dari "informational top-20 setiap 5 menit" → MarketSnapshot lengkap setiap 5–10 detik untuk universe yang dipakai Opportunity Engine |
| `strategy/gridEngine.ts` | **Refactor (minor)** | Implement `Strategy` interface baru (`id='grid'`), tetap pakai logic existing; sumber inventory check beralih ke `TieredRiskManager` |
| `strategy/riskManager.ts` | **Rebuild → `TieredRiskManager`** | Superset: inventory cap lama jadi salah satu tier (`max exposure per pair`); tambah daily/weekly/monthly stop-loss, max active exposure, position timeout, kill switch multi-trigger |
| `core/orderManager.ts` | **Reuse as-is** | Sudah multi-symbol aware, idempotent — dipakai oleh GridStrategy maupun PositionManager/ExecutionEngine baru |
| `core/ledger.ts` | **Extend** | Tambah method untuk tabel baru: `recordPosition`, `recordOpportunity`, `recordDailyPnl`, `recordMonthlyPnl`, `recordSystemEvent` |
| `sql/init.sql` | **Extend (additive, idempotent)** | Tambah kolom ke `market_snapshots`; tabel baru `positions`, `opportunities`, `daily_pnl`, `monthly_pnl`, `system_events` |
| `main.ts` | **Rebuild (wiring)** | Tambah: OpportunityScanner, OpportunityEngine, SafetyEngine, RankingEngine, CapitalAllocator, PositionManager pool, ExecutionEngine, TieredRiskManager, KillSwitch coordinator |
| `config.ts` | **Extend** | Tambah env baru — lihat §4.7 |
| Deploy (`Dockerfile`, `deploy/run.sh`, `~/engine_dev`) | **Reuse as-is** | Tidak ada container baru; AOH hidup di proses bot yang sama |
| `.claude/skills/*` | **Extend** | Tambah konvensi untuk Strategy interface, Tiered Risk, Position lifecycle |

**Prinsip kunci:** strategy/core layer tetap **tidak tahu exchange konkret** (lewat `Exchange` interface) — ini sudah dipenuhi codebase existing dan harus dipertahankan untuk Fase 9 (Indodax).

---

## 3. Arsitektur Target

```
                    ┌─────────────────────────────┐
                    │   BinanceExchange (Exchange) │
                    └──────────────┬───────────────┘
                                    │
        ┌───────────────────────────┼────────────────────────────┐
        ▼                                                          ▼
┌──────────────────┐                                  ┌──────────────────────┐
│ OpportunityScanner│  (every 5-10s, configurable      │ Market data subscribe │
│  → MarketSnapshot │   universe of USDT pairs)        │  (bookTicker → grid)  │
└─────────┬─────────┘                                  └──────────┬────────────┘
          ▼                                                        ▼
┌──────────────────┐   ┌──────────────────┐          ┌──────────────────────┐
│ OpportunityEngine │──▶│  SafetyEngine     │          │   GridStrategy        │
│  → opportunityScore│   │  → safetyScore   │          │  (Plan 1, refactored  │
└─────────┬─────────┘   └─────────┬─────────┘          │   to Strategy)        │
          └──────────┬────────────┘                    └──────────┬────────────┘
                      ▼                                            │
            ┌──────────────────┐                                   │
            │  RankingEngine    │  finalScore = opp × safety        │
            │  → RankedOpportunity[]                                │
            └─────────┬─────────┘                                   │
                      ▼                                            │
            ┌──────────────────┐                                   │
            │ CapitalAllocator  │  (active capital %, top-N weight) │
            └─────────┬─────────┘                                   │
                      ▼                                            │
            ┌──────────────────┐                                   │
            │ PositionManager[] │  state machine OPEN→...→CLOSED    │
            │  + ExecutionEngine│  (entry/exit LIMIT/LIMIT_MAKER)   │
            └─────────┬─────────┘                                   │
                      │                                            │
                      ▼                                            ▼
            ┌─────────────────────────────────────────────────────────┐
            │             OrderManager (reuse as-is)                   │
            └─────────────────────────┬─────────────────────────────────┘
                                        ▼
            ┌─────────────────────────────────────────────────────────┐
            │            TieredRiskManager (portfolio-wide)            │
            │  - per-pair / per-strategy / portfolio exposure caps     │
            │  - daily/weekly/monthly stop-loss                        │
            │  - position timeout (soft/hard)                          │
            │  - Kill Switch (5 triggers) → cancel/close/disable/alert │
            └─────────────────────────┬─────────────────────────────────┘
                                        ▼
            ┌─────────────────────────────────────────────────────────┐
            │   Ledger / Postgres: orders, fills, positions,           │
            │   opportunities, market_snapshots, daily_pnl,            │
            │   monthly_pnl, system_events, ml_dataset                 │
            └─────────────────────────────────────────────────────────┘
```

`GridStrategy` dan setiap `PositionManager` aktif sama-sama mendaftar ke `TieredRiskManager` sebagai "konsumen exposure" — ini yang membuat akuntansi portfolio-wide (keputusan §1.2).

---

## 4. Spesifikasi Komponen Baru

### 4.1 `src/types.ts` — tambahan

```typescript
// --- Strategy abstraction ---
export interface Strategy {
  readonly id: string;        // 'grid' | `position:${positionId}`
  readonly symbol: string;
  readonly exchange: string;
  onBookTicker(ticker: BookTicker): Promise<void>;
  onFill(event: ExecutionReportEvent, order: ExchangeOrder): Promise<void>;
  /** Notional (quote) saat ini dipakai/diminta oleh strategy ini */
  getActiveNotional(): Decimal;
  /** Dipanggil oleh KillSwitch / shutdown: batalkan semua order milik strategy ini */
  shutdown(): Promise<void>;
}

// --- Market data ---
export interface MarketSnapshot {
  exchange: string;
  symbol: string;
  bid: Decimal;
  ask: Decimal;
  mid: Decimal;
  spreadPct: Decimal;
  volume24h: Decimal;
  tradeCount24h: Decimal;
  volatility: Decimal;     // stddev mid return, rolling window (lihat 4.3)
  depthBidQuote: Decimal;  // sum(bid qty * price) within DEPTH_RANGE_PCT of mid
  depthAskQuote: Decimal;
  ts: number;
}

// --- Opportunity / Safety / Ranking ---
export interface OpportunityScoreComponents {
  spreadScore: Decimal;
  volatilityScore: Decimal;
  volumeScore: Decimal;
  liquidityScore: Decimal;
  fillProbability: Decimal;
  feePenalty: Decimal;
  inventoryPenalty: Decimal;
}

export interface Opportunity {
  exchange: string;
  symbol: string;
  opportunityScore: Decimal;
  components: OpportunityScoreComponents;
}

export interface SafetyScoreComponents {
  liquidity: Decimal;
  depthStability: Decimal;
  volumeStability: Decimal;
  spreadAnomalyPenalty: Decimal;
  volatilityPenalty: Decimal;
  pumpRiskPenalty: Decimal;
}

export interface SafetyScore {
  exchange: string;
  symbol: string;
  score: Decimal; // normalized 0..1
  components: SafetyScoreComponents;
}

export interface RankedOpportunity {
  exchange: string;
  symbol: string;
  opportunityScore: Decimal;
  safetyScore: Decimal;
  finalScore: Decimal;
}

// --- Position lifecycle ---
export type PositionStatus = 'OPEN' | 'PARTIAL' | 'FILLED' | 'EXITING' | 'CLOSED';

export interface Position {
  id: number;
  exchange: string;
  symbol: string;
  side: Side;               // entry side (BUY for long-only spot)
  status: PositionStatus;
  entryClientOrderId: string;
  exitClientOrderId: string | null;
  entryPrice: Decimal | null;
  qty: Decimal;
  filledQty: Decimal;
  openedAt: number;
  closedAt: number | null;
  realizedPnl: Decimal | null;
  finalScoreAtEntry: Decimal;
}
```

### 4.2 `src/exchange/Exchange.ts` — tambahan interface

```typescript
export interface OrderbookLevel { price: Decimal; qty: Decimal }
export interface OrderbookDepth { bids: OrderbookLevel[]; asks: OrderbookLevel[] }

interface Exchange {
  // ...existing...
  getOrderbookDepth(symbol: string, limit?: number): Promise<OrderbookDepth>;
}
```

`Ticker24hr` tambah field `tradeCount: Decimal` (Binance 24hr ticker REST sudah mengembalikan field `count`).

**`BinanceExchange.ts`**: implementasi `getOrderbookDepth` via `rest.getOrderBook({ symbol, limit })`, map ke `OrderbookLevel[]` dengan Decimal — pola sama seperti method lain (string→Decimal di adapter boundary), sesuai `exchange-adapter-pattern` skill.

### 4.2b `src/exchange/IndodaxExchange.ts` — adapter baru (Indodax mainnet)

Indodax API (https://github.com/btcid/indodax-official-api-docs) terdiri dari:
- **Public API** (no auth): `/pairs` (daftar pair + presisi), `/ticker/<pair>`, `/depth/<pair>`, `/trades/<pair>`, `/summaries` (semua pair sekaligus).
- **Trade API (TAPI)**: POST ke endpoint tunggal, body `method=<getInfo|trade|openOrders|orderHistory|getOrder|cancelOrder|...>&nonce=<incrementing>`, header `Key`/`Sign` (HMAC-SHA512 dari body, secret sebagai key).

```typescript
export class IndodaxExchange implements Exchange {
  private filtersCache: Map<string, SymbolFilters>;  // dari /pairs, cached
  private nonce: () => number;                        // Date.now()-based, monoton walau restart

  constructor() {
    // baca config.indodaxApiKey / config.indodaxSecret
  }

  async getBalances(): Promise<Balance[]>
    // TAPI getInfo → return.balance{} + return.balance_hold{}
    // → Balance[] (asset uppercase: 'IDR', 'BTC', 'USDT', ...)

  async getSymbolFilters(symbol: string): Promise<SymbolFilters>
    // Public API GET /pairs (cached) → cari entry berdasarkan symbol (mis. 'btcidr')
    // tickSize/stepSize diturunkan dari price_round / trade_decimal pair tsb.
    // minNotional dari field minimum order value di /pairs

  async roundOrder(intent): Promise<{ price: Decimal; qty: Decimal }>
    // 1. round ke tickSize/stepSize (sama prinsip dengan BinanceExchange)
    // 2. ambil getOrderbookDepth(symbol, 1) → bestBid/bestAsk saat ini
    // 3. emulasi post-only:
    //      BUY:  if price >= bestAsk → price = bestAsk - tickSize (mundur 1 tick)
    //      SELL: if price <= bestBid → price = bestBid + tickSize
    //    log warning jika terjadi (indikasi snapshot/quote stale)

  async placeMakerOrder(intent): Promise<ExchangeOrder>
    // roundOrder() → TAPI `trade` { pair, type: 'buy'|'sell', price, idr|<base> }
    // TAPI TIDAK mendukung client order id custom → simpan mapping
    //   clientOrderId (lokal, deterministik seperti Binance) ↔ order_id (dari TAPI response)
    //   di kolom `order_id` tabel `orders` (sudah ada)

  async cancelOrder(symbol, clientOrderId): Promise<void>
    // lookup order_id via ledger/orderManager → TAPI `cancelOrder` { pair, order_id, type }

  async cancelAllOrders(symbol): Promise<void>
    // TAPI `openOrders` { pair } → loop cancelOrder()

  async getOpenOrders(symbol): Promise<ExchangeOrder[]>
    // TAPI `openOrders` { pair } → map ke ExchangeOrder[]

  async getTickers24hr(): Promise<Ticker24hr[]>
    // Public API /summaries → map field 'vol_<base>_<quote>', 'high'/'low', 'last'
    // tradeCount: /summaries tidak selalu sediakan → default 0 untuk pair Indodax
    //   (Opportunity Engine: volumeScore tetap valid, tradeCount-based scoring hanya
    //    berlaku penuh untuk exchange yang menyediakannya — lihat catatan §4.4)

  async getOrderbookDepth(symbol, limit): Promise<OrderbookDepth>
    // Public API /depth/<pair> → map ke OrderbookLevel[]

  async subscribeMarket(symbols, cb): Promise<void>
    // TIDAK ADA WS bookTicker reliable → setInterval(poll, config.indodaxMarketPollIntervalMs)
    //   GET /ticker/<pair> per symbol → emit BookTicker sintetis { bestBid: buy, bestAsk: sell, ts }

  async subscribeUserData(cb): Promise<void>
    // setInterval(poll, config.indodaxUserdataPollIntervalMs):
    //   TAPI `openOrders` + `orderHistory` per pair aktif → diff vs orderManager.openOrders
    //   → emit ExecutionReportEvent sintetis saat status berubah (NEW→PARTIALLY_FILLED/FILLED/CANCELED)

  onWsStatus(cb): void
    // tidak ada WS sungguhan — cb(true) selama polling tidak gagal berturut-turut
    //   > INDODAX_POLL_FAILURE_THRESHOLD kali; cb(false) kalau gagal terus
    //   → TieredRiskManager.onWsStatus() men-trigger kill switch "exchange unavailable"
}
```

**Catatan rate limit & risiko**: Indodax TAPI punya rate limit per-IP (cek docs terbaru sebelum set interval). Polling interval default konservatif (`INDODAX_MARKET_POLL_INTERVAL_MS=3000`, `INDODAX_USERDATA_POLL_INTERVAL_MS=5000`) — naikkan kalau kena 429. Karena tidak ada native post-only, **selalu jalankan `DRY_RUN=true` untuk Indodax sampai langkah QA §6 selesai**, walau Binance side sudah live.

### 4.3 `src/strategy/opportunityScanner.ts` (rebuild dari `marketScanner.ts`)

```typescript
export class OpportunityScanner {
  // rolling mid-price history per symbol untuk hitung volatility
  private midHistory: Map<string, { ts: number; mid: Decimal }[]>;

  constructor(private exchange: Exchange, private ledger: Ledger, private universe: string[]) {}

  start(): void   // setInterval(runOnce, config.scanIntervalMs)  default 7000ms
  stop(): void

  private async runOnce(): Promise<MarketSnapshot[]>
    // 1. tickers = exchange.getTickers24hr() — filter ke this.universe (USDT pairs)
    // 2. untuk symbol dengan likuiditas memadai: exchange.getOrderbookDepth(symbol, 20)
    //    → depthBidQuote/depthAskQuote = sum(price*qty) dalam DEPTH_RANGE_PCT dari mid
    // 3. update midHistory ring buffer (retain VOLATILITY_WINDOW_MS, misal 15 menit)
    // 4. volatility = stddev(return) dari midHistory
    // 5. build MarketSnapshot[] → ledger.recordMarketSnapshot (extended columns)
    // 6. return snapshots untuk dikonsumsi OpportunityEngine
}
```

`universe`: default = semua pair `*USDT` dengan `volume24h > MIN_UNIVERSE_VOLUME_USDT` (filter murah, dihitung sekali per scan dari `getTickers24hr()`, tidak perlu config manual per pair).

### 4.4 `src/strategy/opportunityEngine.ts`

```typescript
export class OpportunityEngine {
  computeOpportunity(snapshot: MarketSnapshot, inventoryQuoteForSymbol: Decimal): Opportunity
    // spreadScore       = snapshot.spreadPct / TARGET_SPREAD_PCT          (normalisasi)
    // volatilityScore   = clamp(snapshot.volatility / TARGET_VOL, 0, 2)
    // volumeScore       = log10(volume24h) / log10(VOLUME_NORM_REF)
    // liquidityScore    = min(depthBidQuote, depthAskQuote) / MIN_DEPTH_QUOTE
    // fillProbability   = clamp(spreadScore * liquidityScore, 0, 1)
    // feePenalty        = ROUNDTRIP_FEE_PCT / snapshot.spreadPct   (makin kecil spread vs fee, makin besar penalty)
    // inventoryPenalty  = inventoryQuoteForSymbol / MAX_EXPOSURE_PER_PAIR_QUOTE
    // opportunityScore  = spreadScore + volatilityScore + volumeScore + liquidityScore + fillProbability
    //                     - feePenalty - inventoryPenalty
}
```

Semua konstanta (`TARGET_SPREAD_PCT`, `TARGET_VOL`, dst.) → `config.ts` dengan default masuk akal, **didokumentasikan sebagai "V1, perlu kalibrasi dari data"** (sesuai catatan PLAN_2 §"Formula V1").

### 4.5 `src/strategy/safetyEngine.ts`

```typescript
export class SafetyEngine {
  computeSafety(snapshot: MarketSnapshot, history: MarketSnapshot[]): SafetyScore
    // liquidity         = normalize(min(depthBidQuote, depthAskQuote))
    // depthStability    = 1 - stddev(depth over history) / mean(depth)
    // volumeStability   = 1 - stddev(volume24h over history) / mean(volume24h)
    // spreadAnomalyPenalty = spreadPct > SPREAD_ANOMALY_THRESHOLD ? penalty : 0
    // volatilityPenalty = volatility > MAX_SAFE_VOL ? penalty : 0
    // pumpRiskPenalty   = priceChangePercent24h > PUMP_THRESHOLD_PCT ? penalty : 0
    // score = clamp(liquidity + depthStability + volumeStability
    //               - spreadAnomalyPenalty - volatilityPenalty - pumpRiskPenalty, 0, 1)
}
```

`history`: rolling window per symbol disimpan di `OpportunityScanner` atau di-query dari `market_snapshots` (beberapa snapshot terakhir).

### 4.6 `src/strategy/rankingEngine.ts`

```typescript
export class RankingEngine {
  rank(opportunities: Opportunity[], safetyScores: Map<string, SafetyScore>): RankedOpportunity[]
    // finalScore = opportunityScore * safetyScore.score
    // sort desc, return all (capital allocator yang filter top-N & threshold)
}
```

### 4.7 `src/strategy/capitalAllocator.ts`

```typescript
export class CapitalAllocator {
  constructor(private risk: TieredRiskManager, private positions: PositionManagerPool) {}

  async allocate(ranked: RankedOpportunity[]): Promise<void>
    // 1. ranked = ranked.filter(r => r.finalScore >= config.minFinalScoreToTrade)
    // 2. activeCapital = totalEquity * config.activeCapitalPct
    // 3. existing = positions.getOpenPositions()  // symbol -> Position
    // 4. top = ranked.slice(0, config.topNOpportunities)
    // 5. weights = config.allocationWeights (e.g. [0.7, 0.2, 0.1] untuk top 3)
    // 6. untuk setiap (rankedOpp, weight) di top:
    //      targetNotional = activeCapital * weight
    //      targetNotional = clamp(targetNotional, MIN_TRADE_NOTIONAL, MAX_TRADE_NOTIONAL)
    //      if risk.canOpenPosition(rankedOpp.symbol, targetNotional):
    //        if !existing.has(symbol): positions.openPosition(rankedOpp, targetNotional)
    // 7. untuk position existing yang symbol-nya TIDAK lagi di `top`
    //    (atau finalScore turun di bawah EXIT_SCORE_THRESHOLD) dan status FILLED:
    //      positions.requestExit(position, reason='score_dropped')
}
```

### 4.8 `src/strategy/positionManager.ts` + `src/strategy/executionEngine.ts`

`PositionManager` (satu instance per opportunity yang sedang dieksekusi) **implement `Strategy`**:

```typescript
export class PositionManager implements Strategy {
  readonly id: string;        // `position:${symbol}:${openedAt}`
  position: Position;

  constructor(
    private exchange: Exchange,
    private orderManager: OrderManager,
    private execution: ExecutionEngine,
    private ledger: Ledger,
    rankedOpp: RankedOpportunity,
    notional: Decimal,
  )

  async open(): Promise<void>
    // execution.placeEntry(symbol, notional) → LIMIT_MAKER dekat best bid (BUY)
    // position.status = 'OPEN'; ledger.recordPosition(position)

  async onFill(event, order): Promise<void>
    // parse: apakah ini entry atau exit order untuk position ini
    // entry FILLED        → status='FILLED', entryPrice=event.lastExecutedPrice
    //                        → execution.placeExit(position) → LIMIT_MAKER di atas entryPrice
    //                          (target = entryPrice * (1 + exitSpreadPct), exitSpreadPct
    //                           diturunkan dari opportunityScore/snapshot saat entry)
    //                        → status='EXITING'
    // entry PARTIALLY_FILLED → status='PARTIAL', filledQty += lastExecutedQty
    // exit FILLED          → status='CLOSED', realizedPnl = ..., ledger.recordPosition(),
    //                          ledger.recordCycle(), notify pool untuk dispose

  async checkTimeout(now: number): Promise<void>
    // holding = now - position.openedAt
    // if status in (OPEN, PARTIAL) && holding > SOFT_TIMEOUT_MS:
    //     cancel & re-place entry lebih agresif (closer to opposite side)
    // if holding > HARD_TIMEOUT_MS:
    //     force exit: cancel entry kalau belum fill; kalau FILLED, exit via LIMIT crossing
    //     (atau MARKET sebagai last resort — sesuai PLAN_2: MARKET hanya untuk emergency exit)

  getActiveNotional(): Decimal   // qty * entryPrice (atau target notional kalau belum fill)
  async shutdown(): Promise<void>  // cancel entry/exit order milik position ini
}
```

`ExecutionEngine`:

```typescript
export class ExecutionEngine {
  constructor(private exchange: Exchange, private orderManager: OrderManager) {}

  async placeEntry(symbol: string, side: Side, notional: Decimal, refPrice: Decimal): Promise<ExchangeOrder>
    // qty = notional / refPrice → orderManager.placeOrder({symbol, side, price: refPrice, qty, clientOrderId: makePositionClientOrderId(...)})
    // selalu LIMIT_MAKER

  async placeExit(symbol: string, side: Side, qty: Decimal, targetPrice: Decimal): Promise<ExchangeOrder>
    // LIMIT_MAKER di targetPrice

  async emergencyExit(symbol: string, side: Side, qty: Decimal): Promise<ExchangeOrder>
    // hanya dipanggil dari hard-timeout / kill switch
    // LIMIT crossing best bid/ask (bukan LIMIT_MAKER) — fallback MARKET kalau LIMIT gagal & posisi harus ditutup
}
```

`PositionManagerPool` (helper, dipakai CapitalAllocator & main.ts): registry `Map<symbol, PositionManager>`, dipanggil tiap tick (`onBookTicker`/`onFill`) untuk semua PM aktif, plus loop periodik `checkTimeout`.

### 4.9 `src/strategy/tieredRiskManager.ts` (rebuild dari `riskManager.ts`)

```typescript
export class TieredRiskManager {
  private peakEquity: Decimal | null = null;
  private periodStartEquity: { day: Decimal; week: Decimal; month: Decimal };
  private killSwitch = false;
  private tradingDisabled = false;
  private exposures: Map<string, Decimal>;  // symbol -> notional saat ini (entry + open orders)

  constructor(private exchange: Exchange, private ledger: Ledger) {}

  // --- portfolio equity (multi-exchange, multi-currency) ---
  async getTotalEquityQuote(): Promise<Decimal>
    // denominasi target = config.equityBaseCurrency (default 'USDT')
    // 1. untuk setiap exchange aktif (binance, indodax):
    //      balances = exchange.getBalances()
    //      untuk setiap balance: nilai = (free+locked) * midPrice(asset, exchange)
    //        - midPrice dari snapshot terakhir OpportunityScanner untuk pair <asset><quoteNative>
    //          (quoteNative = 'USDT' utk Binance, 'IDR' utk Indodax)
    //        - fallback: exchange.getTickers24hr() kalau snapshot belum ada
    // 2. konversi subtotal Indodax (dalam IDR) → USDT pakai kurs dari pair `usdtidr`
    //    di Indodax (snapshot terbaru atau getTickers24hr())
    // 3. return subtotalBinanceUSDT + (subtotalIndodaxIDR / usdtIdrRate)
    //
    // Catatan: usdtIdrRate jadi titik kegagalan tunggal untuk akurasi equity gabungan —
    // kalau snapshot `usdtidr` stale/hilang, log warning & pakai rate terakhir yang valid
    // (jangan biarkan getTotalEquityQuote() throw — TieredRiskManager harus tetap bisa
    //  mengevaluasi drawdown dengan data terakhir yang ada)

  // --- existing, dipertahankan untuk GridStrategy ---
  async getInventoryQuote(symbol: string, midPrice: Decimal): Promise<Decimal>  // tidak berubah

  // --- exposure registration (dipakai semua Strategy) ---
  registerExposure(strategyId: string, symbol: string, notional: Decimal): void
  unregisterExposure(strategyId: string, symbol: string): void

  // --- pre-trade check, dipanggil GridStrategy & CapitalAllocator/PositionManager ---
  async canPlaceOrder(strategyId: string, symbol: string, midPrice: Decimal, orderNotional: Decimal): Promise<boolean>
    // existing checks (killSwitch, orderNotional<=0) tetap
    // + perPairExposure = sum exposures untuk symbol ini (lintas semua strategy)
    //     if perPairExposure + orderNotional > totalEquity * MAX_EXPOSURE_PER_PAIR_PCT → false
    // + totalActiveExposure = sum semua exposures
    //     if totalActiveExposure + orderNotional > totalEquity * MAX_ACTIVE_EXPOSURE_PCT → false
    // + tradingDisabled → false

  async canOpenPosition(symbol: string, notional: Decimal): Promise<boolean>
    // sama seperti canPlaceOrder tapi tanpa strategyId spesifik (dipanggil CapitalAllocator
    // SEBELUM PositionManager dibuat)

  // --- periodic checks, dipanggil dari main.ts setInterval (misal tiap 1 menit) ---
  async checkDrawdown(): Promise<void>
    // equity = getTotalEquityQuote()
    // update peakEquity (existing logic) → trigger killSwitch kalau overall drawdown > DRAWDOWN_STOP_PCT

  async checkPeriodStopLoss(now: Date): Promise<void>
    // reset periodStartEquity.day/week/month saat boundary terlewati (UTC)
    // dayDD   = (periodStartEquity.day   - equity) / periodStartEquity.day
    // weekDD  = (periodStartEquity.week  - equity) / periodStartEquity.week
    // monthDD = (periodStartEquity.month - equity) / periodStartEquity.month
    // if dayDD > DAILY_STOPLOSS_PCT (1%)    → tradingDisabled=true (s.d. reset hari berikutnya), system_event
    // if weekDD > WEEKLY_STOPLOSS_PCT (3%)  → tradingDisabled=true, system_event
    // if monthDD > MONTHLY_STOPLOSS_PCT (5%)→ killSwitch=true, system_event (lebih berat)

  // --- kill switch triggers lain ---
  onWsStatus(connected: boolean): void           // exchange unavailable trigger
  reportBalanceMismatch(): void                  // dipanggil dari reconciliation loop
  reportDbFailure(): void                        // dipanggil dari Ledger error handler
  reportReconciliationFailure(): void

  isKillSwitchActive(): boolean
  isTradingDisabled(): boolean
}
```

**Kill Switch action** (dieksekusi dari `main.ts` saat `killSwitch` baru menyala — observer pattern, mirip `onWsStatus`):
```
1. semua Strategy aktif (GridStrategy + setiap PositionManager) → strategy.shutdown() → cancel semua order
2. setiap PositionManager dengan status FILLED → executionEngine.emergencyExit()
3. tradingDisabled = true (permanen sampai restart/manual reset)
4. ledger.recordSystemEvent({type, severity:'critical', message})
5. sendTelegramAlert(...)
```

### 4.10 Skema DB Baru (`sql/init.sql`, additive — semua `IF NOT EXISTS`)

```sql
-- extend market_snapshots (kolom baru, nullable agar backward-compatible)
ALTER TABLE market_snapshots ADD COLUMN IF NOT EXISTS trade_count_24h NUMERIC;
ALTER TABLE market_snapshots ADD COLUMN IF NOT EXISTS volatility NUMERIC;
ALTER TABLE market_snapshots ADD COLUMN IF NOT EXISTS depth_bid_quote NUMERIC;
ALTER TABLE market_snapshots ADD COLUMN IF NOT EXISTS depth_ask_quote NUMERIC;
ALTER TABLE market_snapshots ADD COLUMN IF NOT EXISTS exchange TEXT NOT NULL DEFAULT 'binance';

-- opportunities: snapshot ranking tiap scan cycle
CREATE TABLE IF NOT EXISTS opportunities (
    id                BIGSERIAL PRIMARY KEY,
    exchange          TEXT NOT NULL,
    symbol            TEXT NOT NULL,
    opportunity_score NUMERIC NOT NULL,
    safety_score      NUMERIC NOT NULL,
    final_score       NUMERIC NOT NULL,
    components        JSONB,
    ts                TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_opportunities_ts ON opportunities (ts);
CREATE INDEX IF NOT EXISTS idx_opportunities_symbol_ts ON opportunities (symbol, ts);

-- positions: lifecycle tiap opportunity yang dieksekusi
CREATE TABLE IF NOT EXISTS positions (
    id                    BIGSERIAL PRIMARY KEY,
    exchange              TEXT NOT NULL,
    symbol                TEXT NOT NULL,
    strategy              TEXT NOT NULL,           -- 'grid' | 'opportunity'
    side                  TEXT NOT NULL,
    status                TEXT NOT NULL,           -- OPEN/PARTIAL/FILLED/EXITING/CLOSED
    entry_client_order_id TEXT,
    exit_client_order_id  TEXT,
    entry_price           NUMERIC,
    qty                   NUMERIC NOT NULL,
    filled_qty            NUMERIC NOT NULL DEFAULT 0,
    final_score_at_entry  NUMERIC,
    realized_pnl          NUMERIC,
    opened_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_at             TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_positions_status ON positions (status);
CREATE INDEX IF NOT EXISTS idx_positions_symbol ON positions (symbol);

-- daily_pnl / monthly_pnl: untuk tiered stop-loss & reporting
CREATE TABLE IF NOT EXISTS daily_pnl (
    date          DATE PRIMARY KEY,
    start_equity  NUMERIC NOT NULL,
    end_equity    NUMERIC,
    realized_pnl  NUMERIC NOT NULL DEFAULT 0,
    max_drawdown_pct NUMERIC
);

CREATE TABLE IF NOT EXISTS monthly_pnl (
    month         DATE PRIMARY KEY,    -- first day of month
    start_equity  NUMERIC NOT NULL,
    end_equity    NUMERIC,
    realized_pnl  NUMERIC NOT NULL DEFAULT 0,
    max_drawdown_pct NUMERIC
);

-- system_events: kill switch & operational events
CREATE TABLE IF NOT EXISTS system_events (
    id        BIGSERIAL PRIMARY KEY,
    type      TEXT NOT NULL,   -- drawdown | ws_down | balance_mismatch | db_failure | reconciliation_failure | period_stoploss
    severity  TEXT NOT NULL,   -- info | warning | critical
    message   TEXT,
    ts        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_system_events_ts ON system_events (ts);
```

`ledger.ts` tambah: `recordOpportunity`, `recordPosition` (upsert by id, mirip `recordOrder`), `upsertDailyPnl`, `upsertMonthlyPnl`, `recordSystemEvent`.

### 4.11 `src/config.ts` — env baru

```
# --- AOH: scanner & universe ---
OPPORTUNITY_SCAN_INTERVAL_MS=7000
MIN_UNIVERSE_VOLUME_USDT=5000000      # filter pair masuk universe scanning
VOLATILITY_WINDOW_MS=900000           # 15 menit rolling window
DEPTH_RANGE_PCT=0.005                 # ±0.5% dari mid untuk depth_bid/ask

# --- Opportunity Engine (V1 — perlu kalibrasi) ---
TARGET_SPREAD_PCT=0.004
TARGET_VOLATILITY=0.01
VOLUME_NORM_REF_USDT=50000000
MIN_DEPTH_QUOTE=10000
ROUNDTRIP_FEE_PCT=0.002

# --- Safety Engine ---
SPREAD_ANOMALY_PCT=0.02
MAX_SAFE_VOLATILITY=0.03
PUMP_THRESHOLD_PCT=0.15

# --- Capital Allocator ---
MIN_FINAL_SCORE_TO_TRADE=0.5
EXIT_SCORE_THRESHOLD=0.2
TOP_N_OPPORTUNITIES=3
ALLOCATION_WEIGHTS=0.7,0.2,0.1
ACTIVE_CAPITAL_PCT=0.5                # = "Max Active Exposure" PLAN_2
MIN_TRADE_NOTIONAL=10
MAX_TRADE_NOTIONAL=100

# --- Tiered Risk Manager ---
MAX_EXPOSURE_PER_PAIR_PCT=0.25
DAILY_STOPLOSS_PCT=0.01
WEEKLY_STOPLOSS_PCT=0.03
MONTHLY_STOPLOSS_PCT=0.05
POSITION_TIMEOUT_SOFT_MS=14400000     # 4 jam
POSITION_TIMEOUT_HARD_MS=86400000     # 24 jam

# --- Reconciliation / kill switch ---
RECONCILIATION_INTERVAL_MS=60000

# --- Multi-exchange (Binance + Indodax) ---
EXCHANGES=binance,indodax              # adapter aktif; strategy/risk layer iterate semua
EQUITY_BASE_CURRENCY=USDT              # denominasi portfolio-wide (lihat §4.9)
INDODAX_API_KEY=
INDODAX_SECRET=
INDODAX_MARKET_POLL_INTERVAL_MS=3000
INDODAX_USERDATA_POLL_INTERVAL_MS=5000
INDODAX_POLL_FAILURE_THRESHOLD=5       # berturut-turut gagal → onWsStatus(false)
INDODAX_DRY_RUN=true                   # override per-exchange; tetap true sampai QA §6 selesai
```

`config.ts` parsing pattern (zod `.coerce.number()`, comma-split untuk `ALLOCATION_WEIGHTS`) mengikuti pola existing (`SYMBOLS`, `GRID_SPACING_PCT`).

---

## 5. Roadmap Implementasi Bertahap

Mapping ke 10 fase PLAN_2, disesuaikan dengan kondisi codebase yang sudah maju:

| Fase PLAN_2 | Status | Pekerjaan di plan ini |
|---|---|---|
| **1. Core Infrastructure** | ✅ Sudah ada | Hanya extend `config.ts` (§4.11) |
| **2. Exchange Adapters (Binance + Indodax)** | 🔨 Sebagian baru | Binance: tambah `getOrderbookDepth` + `tradeCount` (§4.2). Indodax: `IndodaxExchange.ts` baru sejak awal (§4.2b), `DRY_RUN`/polling-only sampai §6 selesai |
| **3. Scanner** | 🔨 Baru | `OpportunityScanner` (§4.3) — **observasional**, tulis ke `market_snapshots` (extended) + `opportunities` (tanpa OpportunityEngine dulu jika ingin incremental; tapi karena scope = full, langsung sekalian §3.4) |
| **4. Opportunity Engine** | 🔨 Baru | `OpportunityEngine` + `SafetyEngine` + `RankingEngine` (§4.4–4.6), tulis hasil ke `opportunities` table. **Belum trading** — tahap ini bisa di-deploy & dijalankan paralel dengan grid bot live tanpa risiko tambahan. |
| **5. Execution Engine** | 🔨 Baru | `ExecutionEngine` + `PositionManager` + `Strategy` interface (§4.1, 4.8). Refactor `GridEngine` → `GridStrategy` (implement `Strategy`). |
| **6. Risk Manager** | 🔨 Baru | `TieredRiskManager` + Kill Switch coordinator (§4.9). `GridStrategy` & `PositionManager` register exposure ke sini. |
| **7. Paper Trading** | ▶ Proses | Jalankan AOH lengkap (Fase 3–6) dengan `DRY_RUN=true` untuk `PositionManager`, grid tetap seperti biasa (atau juga `DRY_RUN` kalau ingin paling aman). Bandingkan `opportunities` table vs outcome aktual (kalau real order jalan) selama beberapa minggu. |
| **8. Live Trading kecil** | ▶ Proses | `DRY_RUN=false` untuk `PositionManager` dengan `ACTIVE_CAPITAL_PCT` kecil (mis. 0.1–0.2) & `MAX_TRADE_NOTIONAL` kecil. Monitor `daily_pnl`/`system_events`. |
| **9. Indodax Live Trading** | ▶ Proses | Adapter sudah ada dari Fase 2. Setelah QA §6 (Indodax) lulus & Fase 8 (Binance live kecil) stabil, set `INDODAX_DRY_RUN=false` dengan `MAX_TRADE_NOTIONAL` kecil. Tidak ada perubahan di strategy layer (exchange-agnostic). |
| **10. Optimization/ML** | ⏸ Deferred | Setelah `opportunities`+`positions`+`ml_dataset` cukup data; reuse pola ML existing (§10/§11 PLAN_1). |

### Urutan kerja konkret (per file, dalam 1 repo `binance-mm-bot`)

1. `src/types.ts` — tambah semua type baru §4.1 (non-breaking, additive).
2. `src/exchange/Exchange.ts` + `BinanceExchange.ts` — `getOrderbookDepth`, `Ticker24hr.tradeCount`.
3. `src/exchange/IndodaxExchange.ts` — baru (§4.2b). Implementasi penuh tapi **selalu `DRY_RUN`/polling-only** sampai §6 (Indodax) lulus. Tes standalone: `getBalances()` + `getSymbolFilters('btcidr')` + `getOrderbookDepth('btcidr')` terhadap mainnet (read-only, aman).
4. `sql/init.sql` — tambahan §4.10 (idempotent, aman dijalankan di DB existing `trading_data`). Tambah kolom `exchange` di `market_snapshots` dipakai untuk membedakan baris Binance vs Indodax.
5. `src/core/ledger.ts` — method baru (§4.10 terakhir).
6. `src/strategy/opportunityScanner.ts` — baru (§4.3), universe = pair USDT di Binance **+ pair IDR di Indodax** (termasuk `usdtidr` untuk konversi kurs — selalu dimasukkan ke universe terlepas dari volume filter).
7. `src/strategy/opportunityEngine.ts`, `safetyEngine.ts`, `rankingEngine.ts` — baru (§4.4–4.6). `feePenalty`/`ROUNDTRIP_FEE_PCT` per-exchange (Binance ~0.2%, Indodax ~0.46%).
8. Wiring sementara di `main.ts`: jalankan scanner+engines untuk kedua exchange, tulis ke `opportunities` (kolom `exchange` membedakan asal), **belum ada CapitalAllocator/PositionManager** → checkpoint Fase 7 versi awal (observasional, risiko nol — termasuk untuk Indodax karena IndodaxExchange di langkah 3 hanya dipakai untuk REST read-only di sini).
9. `src/strategy/gridEngine.ts` → refactor implement `Strategy` (id='grid'), tidak ubah logic inti. (Grid tetap Binance-only untuk saat ini.)
10. `src/strategy/tieredRiskManager.ts` — baru, gantikan `riskManager.ts`. Implement `getTotalEquityQuote()` multi-exchange (§4.9) sejak awal — walau Indodax belum trading, equity IDR-nya sudah ikut diperhitungkan dalam portfolio-wide drawdown.
11. `src/strategy/executionEngine.ts`, `positionManager.ts`, `capitalAllocator.ts` — baru (§4.7–4.8). `ExecutionEngine.placeEntry/placeExit` harus dispatch ke `Exchange` yang sesuai per `RankedOpportunity.exchange` — untuk Indodax, jalur `roundOrder` pakai emulasi post-only (§4.2b) dan tetap dikontrol `INDODAX_DRY_RUN`.
12. `main.ts` — wiring penuh: CapitalAllocator dipanggil setiap akhir `OpportunityScanner.runOnce()` (lintas exchange), KillSwitch coordinator, reconciliation loop per exchange, periodic `checkPeriodStopLoss`/`checkDrawdown`.
13. `.claude/skills/` — update `binance-mm-conventions` (tambah: Strategy interface wajib untuk semua strategi baru, semua exposure harus register ke TieredRiskManager, setiap adapter exchange baru wajib expose `onWsStatus` walau via polling) + tambah skill baru `aoh-position-lifecycle` kalau perlu.

Setiap langkah 1–8 **tidak mengubah behavior trading existing** — aman dideploy ke VPS kapan saja (extend schema, tambah modul baru yang belum dipanggil/observasional, Indodax read-only). Langkah 9–12 adalah perubahan yang menyentuh trading loop — harus lewat QA (lihat §6) sebelum `DRY_RUN=false` / `INDODAX_DRY_RUN=false`.

---

## 6. Verifikasi & Testing

1. **Unit tests** (`vitest`, pola existing): `opportunityEngine`, `safetyEngine`, `rankingEngine` — uji formula dengan snapshot sintetis (termasuk edge case: volume=0, spread=0, divide-by-zero).
2. **Schema migration**: jalankan `sql/init.sql` terbaru terhadap DB `trading_data` di VPS (idempotent — aman re-run); verifikasi `\d positions`, `\d opportunities`, dll.
3. **Observational rollout** (checkpoint langkah 7 di §5): deploy dengan `OpportunityScanner` + Engines aktif, grid bot tetap berjalan seperti sekarang. Verifikasi:
   - `select * from opportunities order by ts desc limit 20;` — score masuk akal (BTCUSDT dkk tidak score negatif ekstrem/NaN).
   - `select * from market_snapshots order by ts desc limit 5;` — kolom baru (`volatility`, `depth_*`, `trade_count_24h`) terisi.
   - Resource: `docker stats` — pastikan masih dalam limit 256m (scanner tambahan REST calls per cycle untuk universe → cek rate limit weight Binance, throttle universe size kalau perlu).
4. **GridStrategy refactor**: setelah refactor ke `Strategy` interface + `TieredRiskManager`, jalankan QA yang sama seperti deployment sebelumnya (DRY_RUN true→false, graceful shutdown cancel order, `/metrics`) untuk memastikan **tidak ada regresi** pada grid bot yang sudah live.
5. **PositionManager/ExecutionEngine** (Fase 5–6): `DRY_RUN=true` dulu — verifikasi state machine `positions` table berpindah OPEN→FILLED→EXITING→CLOSED dengan benar dari simulasi fill (gunakan executionReport palsu / testnet fill asli kalau testnet cukup likuid).
6. **Kill Switch drill**: simulasikan masing-masing 5 trigger (matikan WS sementara, paksa `reportBalanceMismatch()`, dll.) di environment testnet, verifikasi: semua order ter-cancel, posisi FILLED ter-emergency-exit, `system_events` tercatat, Telegram alert terkirim (kalau token diisi), `tradingDisabled=true` bertahan setelah restart.
7. **Paper trading** (Fase 7): minimal 2 minggu sesuai PLAN_2, evaluasi `daily_pnl`/`monthly_pnl` vs target (drawdown <5%, dst.) sebelum lanjut Fase 8.

### 6.1 QA Khusus Indodax (sebelum `INDODAX_DRY_RUN=false`)

Karena tidak ada testnet publik dan modal Indodax adalah **uang nyata**:

1. **Read-only check** (aman, lakukan di awal — langkah 3 §5): `getBalances()` (cocokkan dengan saldo di app/web Indodax), `getSymbolFilters('btcidr')`, `getOrderbookDepth('btcidr')`, `getTickers24hr()` — pastikan parsing & Decimal conversion benar.
2. **Polling stability**: jalankan `subscribeMarket`/`subscribeUserData` (polling) selama beberapa jam, pastikan tidak kena rate-limit (429) pada interval default, dan `onWsStatus` tetap `true`.
3. **Konversi kurs**: pastikan `usdtidr` masuk universe scanner dan `getTotalEquityQuote()` menghasilkan angka portfolio total yang **masuk akal** (bandingkan manual: saldo IDR / kurs ≈ kontribusi USDT-nya).
4. **Maker-emulation dry run**: di `DRY_RUN`, log setiap kali `roundOrder` Indodax mendeteksi harga akan langsung match dan mundur 1 tick — pastikan frekuensinya rendah (kalau sering, snapshot terlalu stale untuk dipakai entry).
5. **Order kecil nyata** (baru setelah 1–4 lulus): satu kali `placeMakerOrder` dengan `MIN_TRADE_NOTIONAL` Indodax terendah yang diizinkan, verifikasi muncul di `openOrders` & web Indodax, lalu `cancelOrder` manual — konfirmasi mapping `clientOrderId ↔ order_id` benar di tabel `orders`.
6. Baru setelah 1–5 lulus dan Fase 8 (Binance) berjalan stabil → `INDODAX_DRY_RUN=false` dengan `MAX_TRADE_NOTIONAL` kecil.

---

## 7. Hal yang Sengaja Tidak Dikerjakan Sekarang

- **Indodax LIVE trading** — adapter dibangun sejak awal (§0.1, §4.2b), tapi tetap `INDODAX_DRY_RUN=true` sampai QA §6.1 lulus dan Fase 8 (Binance live kecil) stabil.
- **ML Advisor** (Fase 10) — butuh dataset dari `opportunities`/`positions` yang baru mulai terkumpul setelah Fase 3–4 jalan.
- **Multi-account / multi-API-key** — di luar scope PLAN_2 v1.0.
- **Container tambahan** (Prometheus/Grafana) — tetap memakai `/metrics` + Postgres seperti sekarang (§16 PLAN_1), cukup tambah metrik baru (`bot_open_positions`, `bot_active_exposure_quote`, `bot_final_score_top`) ke endpoint existing.
