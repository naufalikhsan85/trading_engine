import { createHmac } from 'crypto';
import { Decimal } from 'decimal.js';
import type {
  Balance,
  ExchangeOrder,
  ExecutionCb,
  ExecutionReportEvent,
  MarketCb,
  OrderbookDepth,
  OrderIntent,
  OrderStatus,
  SymbolFilters,
  Ticker24hr,
} from '../types.js';
import type { Exchange } from './Exchange.js';
import { config } from '../config.js';
import { logger } from '../logger.js';

const TAPI_URL = 'https://indodax.com/tapi';
const PUBLIC_URL = 'https://indodax.com/api';

interface PairInfo {
  /** Public API URL slug / our `symbol`, e.g. 'btcidr' (from /pairs `id`) */
  tickerId: string;
  /** TAPI `pair` param and /summaries key, e.g. 'btc_idr' (from /pairs `ticker_id`) */
  tapiPair: string;
  /** TAPI trade amount param name, e.g. 'btc' */
  tradedCurrency: string;
  /** Quote currency, e.g. 'idr' */
  baseCurrency: string;
  /** Price tick size in quote currency (from /pairs `pricescale`), e.g. 1000 IDR */
  tickSize: Decimal;
  /** Qty step size in base currency. V1 default 1e-8, needs calibration during §6.1 QA. */
  stepSize: Decimal;
  tradeMinTraded: Decimal;
  tradeMinBase: Decimal;
}

// TradeAPI 2.0's `trade` accepts/echoes `client_order_id`, and `openOrders`
// returns it per-order. We send it and prefer it when present, but keep the
// order_id-based maps below as a fallback for older accounts/edge cases.

interface TrackedOrder {
  clientOrderId: string;
  orderId: number;
  symbol: string;
  side: 'BUY' | 'SELL';
  price: Decimal;
  qty: Decimal;
  executedQty: Decimal;
  status: OrderStatus;
}

/**
 * Indodax adapter: REST-only TAPI (HMAC-SHA512 + nonce) for trading/account,
 * Public API for market data. No native push streams -> subscribeMarket /
 * subscribeUserData use polling. Always run with config.indodaxDryRun=true
 * until the §6.1 QA checklist passes (no public Indodax testnet exists).
 */
export class IndodaxExchange implements Exchange {
  private pairsCache: Map<string, PairInfo> | null = null;
  private lastNonce = 0;
  private wsStatusCbs: ((connected: boolean) => void)[] = [];
  private consecutivePollFailures = 0;

  /** clientOrderId <-> Indodax order_id, since TAPI has no custom client id. */
  private trackedOrders = new Map<string, TrackedOrder>();
  private orderIdToClientId = new Map<number, string>();

  private nextNonce(): number {
    const n = Math.max(Date.now(), this.lastNonce + 1);
    this.lastNonce = n;
    return n;
  }

  private async tapiRequest<T>(method: string, params: Record<string, string> = {}): Promise<T> {
    if (!config.indodaxApiKey || !config.indodaxSecret) {
      throw new Error('INDODAX_API_KEY / INDODAX_SECRET not configured');
    }
    const body = new URLSearchParams({ method, nonce: String(this.nextNonce()), ...params }).toString();
    const sign = createHmac('sha512', config.indodaxSecret).update(body).digest('hex');

    const res = await fetch(TAPI_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Key: config.indodaxApiKey,
        Sign: sign,
      },
      body,
    });

    const json = (await res.json()) as { success: 0 | 1; return?: T; error?: string };
    if (!json.success) {
      throw new Error(`Indodax TAPI ${method} failed: ${json.error ?? 'unknown error'}`);
    }
    return json.return as T;
  }

  private async publicRequest<T>(path: string): Promise<T> {
    const res = await fetch(`${PUBLIC_URL}/${path}`);
    if (!res.ok) {
      throw new Error(`Indodax public API ${path} failed: ${res.status} ${res.statusText}`);
    }
    return (await res.json()) as T;
  }

  private recordPollResult(ok: boolean): void {
    if (ok) {
      this.consecutivePollFailures = 0;
      this.wsStatusCbs.forEach((cb) => cb(true));
    } else {
      this.consecutivePollFailures++;
      if (this.consecutivePollFailures >= config.indodaxPollFailureThreshold) {
        this.wsStatusCbs.forEach((cb) => cb(false));
      }
    }
  }

  onWsStatus(cb: (connected: boolean) => void): void {
    this.wsStatusCbs.push(cb);
  }

  // --- Pair metadata (Public API /pairs, cached) ---

  private async loadPairs(): Promise<Map<string, PairInfo>> {
    if (this.pairsCache) return this.pairsCache;

    const pairs = await this.publicRequest<
      {
        id: string;
        ticker_id: string;
        traded_currency: string;
        base_currency: string;
        pricescale?: number;
        trade_min_traded_currency: string;
        trade_min_base_currency: string;
      }[]
    >('pairs');

    const map = new Map<string, PairInfo>();
    for (const p of pairs) {
      map.set(p.id.toLowerCase(), {
        tickerId: p.id.toLowerCase(),
        tapiPair: p.ticker_id.toLowerCase(),
        tradedCurrency: p.traded_currency.toLowerCase(),
        baseCurrency: p.base_currency.toLowerCase(),
        tickSize: new Decimal(p.pricescale ?? 1),
        stepSize: new Decimal('0.00000001'),
        tradeMinTraded: new Decimal(p.trade_min_traded_currency ?? '0'),
        tradeMinBase: new Decimal(p.trade_min_base_currency ?? '0'),
      });
    }
    this.pairsCache = map;
    return map;
  }

  private async getPairInfo(symbol: string): Promise<PairInfo> {
    const pairs = await this.loadPairs();
    const info = pairs.get(symbol.toLowerCase());
    if (!info) {
      throw new Error(`Indodax pair ${symbol} not found in /pairs`);
    }
    return info;
  }

  async getSymbolFilters(symbol: string): Promise<SymbolFilters> {
    const info = await this.getPairInfo(symbol);
    return {
      symbol: info.tickerId,
      tickSize: info.tickSize,
      stepSize: info.stepSize,
      minQty: info.tradeMinTraded,
      minNotional: info.tradeMinBase,
    };
  }

  // --- Account ---

  async getBalances(): Promise<Balance[]> {
    const info = await this.tapiRequest<{
      balance: Record<string, string>;
      balance_hold?: Record<string, string>;
    }>('getInfo');

    const hold = info.balance_hold ?? {};
    return Object.entries(info.balance).map(([asset, free]) => ({
      asset: asset.toUpperCase(),
      free: new Decimal(free),
      locked: new Decimal(hold[asset] ?? '0'),
    }));
  }

  // --- Order rounding / post-only emulation ---

  async roundOrder(intent: OrderIntent): Promise<{ price: Decimal; qty: Decimal }> {
    const filters = await this.getSymbolFilters(intent.symbol);

    const roundToStep = (value: Decimal, step: Decimal, mode: Decimal.Rounding): Decimal => {
      if (step.isZero()) return value;
      return value.dividedBy(step).toDecimalPlaces(0, mode).times(step);
    };

    const priceRoundMode = intent.side === 'BUY' ? Decimal.ROUND_DOWN : Decimal.ROUND_UP;
    let price = roundToStep(intent.price, filters.tickSize, priceRoundMode);
    const qty = roundToStep(intent.qty, filters.stepSize, Decimal.ROUND_DOWN);

    if (qty.lessThan(filters.minQty)) {
      throw new Error(`qty ${qty.toString()} below minQty ${filters.minQty.toString()} for ${intent.symbol}`);
    }
    const notional = price.times(qty);
    if (notional.lessThan(filters.minNotional)) {
      throw new Error(
        `notional ${notional.toString()} below minNotional ${filters.minNotional.toString()} for ${intent.symbol}`,
      );
    }

    // Indodax has no LIMIT_MAKER/post-only order type: check the book and back off
    // one tick if our price would immediately cross (emulated maker-only).
    const depth = await this.getOrderbookDepth(intent.symbol, 1);
    const bestBid = depth.bids[0]?.price;
    const bestAsk = depth.asks[0]?.price;

    if (intent.side === 'BUY' && bestAsk && price.greaterThanOrEqualTo(bestAsk)) {
      logger.warn(
        { component: 'exchange', exchange: 'indodax', symbol: intent.symbol, price: price.toString(), bestAsk: bestAsk.toString() },
        'post-only emulation: BUY price would cross book, backing off 1 tick',
      );
      price = bestAsk.minus(filters.tickSize);
    } else if (intent.side === 'SELL' && bestBid && price.lessThanOrEqualTo(bestBid)) {
      logger.warn(
        { component: 'exchange', exchange: 'indodax', symbol: intent.symbol, price: price.toString(), bestBid: bestBid.toString() },
        'post-only emulation: SELL price would cross book, backing off 1 tick',
      );
      price = bestBid.plus(filters.tickSize);
    }

    return { price, qty };
  }

  // --- Trading ---

  async placeMakerOrder(intent: OrderIntent): Promise<ExchangeOrder> {
    const { price, qty } = await this.roundOrder(intent);
    const info = await this.getPairInfo(intent.symbol);

    const result = await this.tapiRequest<{ order_id: number | string }>('trade', {
      pair: info.tapiPair,
      type: intent.side === 'BUY' ? 'buy' : 'sell',
      price: price.toString(),
      [info.tradedCurrency]: qty.toString(),
      client_order_id: intent.clientOrderId,
    });

    const orderId = Number(result.order_id);
    const order: ExchangeOrder = {
      symbol: info.tickerId,
      side: intent.side,
      price,
      qty,
      executedQty: new Decimal(0),
      clientOrderId: intent.clientOrderId,
      orderId,
      status: 'NEW',
      type: 'LIMIT',
    };

    this.trackedOrders.set(intent.clientOrderId, {
      clientOrderId: intent.clientOrderId,
      orderId,
      symbol: info.tickerId,
      side: intent.side,
      price,
      qty,
      executedQty: new Decimal(0),
      status: 'NEW',
    });
    this.orderIdToClientId.set(orderId, intent.clientOrderId);

    logger.info(
      { component: 'order', exchange: 'indodax', clientOrderId: intent.clientOrderId, orderId, symbol: info.tickerId, side: intent.side, price: price.toString(), qty: qty.toString() },
      'placed Indodax order (maker-emulated)',
    );

    return order;
  }

  async cancelOrder(symbol: string, clientOrderId: string): Promise<void> {
    const tracked = this.trackedOrders.get(clientOrderId);
    if (!tracked) {
      logger.warn({ component: 'order', exchange: 'indodax', clientOrderId }, 'cancelOrder: no tracked order_id, skipping');
      return;
    }
    const info = await this.getPairInfo(symbol);
    await this.tapiRequest('cancelOrder', {
      pair: info.tapiPair,
      order_id: String(tracked.orderId),
      type: tracked.side === 'BUY' ? 'buy' : 'sell',
    });

    this.trackedOrders.delete(clientOrderId);
    this.orderIdToClientId.delete(tracked.orderId);
    logger.info({ component: 'order', exchange: 'indodax', clientOrderId, orderId: tracked.orderId }, 'cancelled Indodax order');
  }

  async cancelAllOrders(symbol: string): Promise<void> {
    const open = await this.getOpenOrders(symbol);
    for (const order of open) {
      await this.cancelOrder(symbol, order.clientOrderId);
    }
  }

  async getOpenOrders(symbol: string): Promise<ExchangeOrder[]> {
    const info = await this.getPairInfo(symbol);
    const result = await this.tapiRequest<{
      orders: {
        order_id: number;
        client_order_id?: string;
        type: 'buy' | 'sell';
        price: Record<string, string> | string;
        [key: string]: unknown;
      }[];
    }>('openOrders', { pair: info.tapiPair });

    return (result.orders ?? []).map((o) => {
      const clientOrderId = o.client_order_id || this.orderIdToClientId.get(o.order_id) || `indodax-${o.order_id}`;
      const priceVal =
        typeof o.price === 'string' ? o.price : o.price?.[info.baseCurrency] ?? '0';
      const orderAmount = new Decimal((o[`order_${info.tradedCurrency}`] as string) ?? '0');
      const remainAmount = new Decimal((o[`remain_${info.tradedCurrency}`] as string) ?? orderAmount.toString());
      const executedQty = orderAmount.minus(remainAmount);

      return {
        symbol: info.tickerId,
        side: o.type === 'buy' ? 'BUY' : 'SELL',
        price: new Decimal(priceVal),
        qty: orderAmount,
        executedQty,
        clientOrderId,
        orderId: o.order_id,
        status: executedQty.greaterThan(0) ? 'PARTIALLY_FILLED' : 'NEW',
        type: 'LIMIT',
      };
    });
  }

  // --- Market data (Public API) ---

  async getTickers24hr(): Promise<Ticker24hr[]> {
    const pairs = await this.loadPairs();
    const summaries = await this.publicRequest<{
      tickers: Record<string, { buy: string; sell: string; vol_idr?: string; vol_usdt?: string; last: string; high?: string; low?: string }>;
    }>('summaries');

    const result: Ticker24hr[] = [];
    for (const [tickerId, info] of pairs) {
      const t = summaries.tickers[info.tapiPair];
      if (!t) continue;
      const volume = new Decimal(t[`vol_${info.baseCurrency}` as keyof typeof t] ?? '0');
      const last = new Decimal(t.last ?? '0');
      const high = new Decimal(t.high ?? t.last ?? '0');
      const low = new Decimal(t.low ?? t.last ?? '0');
      const open = high.plus(low).dividedBy(2);
      const priceChangePercent = open.isZero() ? new Decimal(0) : last.minus(open).dividedBy(open).times(100);

      result.push({
        symbol: tickerId,
        bidPrice: new Decimal(t.buy ?? '0'),
        askPrice: new Decimal(t.sell ?? '0'),
        volume,
        priceChangePercent,
        // Indodax /summaries doesn't expose a trade count -> default to 0
        // (trade-count-based opportunity scoring is exchange-specific, see §4.4)
        tradeCount: new Decimal(0),
      });
    }
    return result;
  }

  async getOrderbookDepth(symbol: string, limit = 20): Promise<OrderbookDepth> {
    const info = await this.getPairInfo(symbol);
    const depth = await this.publicRequest<{ buy: [string, string][]; sell: [string, string][] }>(`depth/${info.tickerId}`);

    const toLevels = (levels: [string, string][]): { price: Decimal; qty: Decimal }[] =>
      levels.slice(0, limit).map(([price, qty]) => ({ price: new Decimal(price), qty: new Decimal(qty) }));

    return {
      bids: toLevels(depth.buy ?? []),
      asks: toLevels(depth.sell ?? []),
    };
  }

  // --- Polling-based "streams" ---

  async subscribeMarket(symbols: string[], cb: MarketCb): Promise<void> {
    const poll = async (): Promise<void> => {
      for (const symbol of symbols) {
        try {
          const info = await this.getPairInfo(symbol);
          const ticker = await this.publicRequest<{ ticker: { buy: string; sell: string; server_time?: number } }>(
            `ticker/${info.tickerId}`,
          );
          cb({
            symbol: info.tickerId,
            bestBid: new Decimal(ticker.ticker.buy),
            bestAsk: new Decimal(ticker.ticker.sell),
            ts: ticker.ticker.server_time ? ticker.ticker.server_time * 1000 : Date.now(),
          });
          this.recordPollResult(true);
        } catch (err) {
          logger.error({ component: 'exchange', exchange: 'indodax', symbol, err }, 'market polling failed');
          this.recordPollResult(false);
        }
      }
    };

    setInterval(() => void poll(), config.indodaxMarketPollIntervalMs);
    await poll();
  }

  async subscribeUserData(cb: ExecutionCb): Promise<void> {
    const poll = async (): Promise<void> => {
      const symbols = new Set([...this.trackedOrders.values()].map((o) => o.symbol));
      for (const symbol of symbols) {
        try {
          const open = await this.getOpenOrders(symbol);
          const openIds = new Set(open.map((o) => o.orderId));

          for (const [clientOrderId, tracked] of this.trackedOrders) {
            if (tracked.symbol !== symbol) continue;
            const current = open.find((o) => o.orderId === tracked.orderId);

            if (current) {
              if (current.executedQty.greaterThan(tracked.executedQty)) {
                const lastExecutedQty = current.executedQty.minus(tracked.executedQty);
                tracked.executedQty = current.executedQty;
                tracked.status = current.status;
                cb({
                  symbol: tracked.symbol,
                  side: tracked.side,
                  clientOrderId,
                  orderId: tracked.orderId,
                  status: current.status,
                  price: tracked.price,
                  qty: tracked.qty,
                  lastExecutedQty,
                  lastExecutedPrice: tracked.price,
                  commission: new Decimal(0),
                  commissionAsset: null,
                  isMaker: true,
                  tradeTime: Date.now(),
                });
              }
            } else if (!openIds.has(tracked.orderId)) {
              // Order no longer open: fully filled or cancelled. Without order
              // history detail we treat any remaining qty as filled.
              const remaining = tracked.qty.minus(tracked.executedQty);
              const status: OrderStatus = remaining.greaterThan(0) ? 'FILLED' : tracked.status;
              if (remaining.greaterThan(0)) {
                tracked.executedQty = tracked.qty;
                cb({
                  symbol: tracked.symbol,
                  side: tracked.side,
                  clientOrderId,
                  orderId: tracked.orderId,
                  status,
                  price: tracked.price,
                  qty: tracked.qty,
                  lastExecutedQty: remaining,
                  lastExecutedPrice: tracked.price,
                  commission: new Decimal(0),
                  commissionAsset: null,
                  isMaker: true,
                  tradeTime: Date.now(),
                });
              }
              this.trackedOrders.delete(clientOrderId);
              this.orderIdToClientId.delete(tracked.orderId);
            }
          }
          this.recordPollResult(true);
        } catch (err) {
          logger.error({ component: 'exchange', exchange: 'indodax', symbol, err }, 'user data polling failed');
          this.recordPollResult(false);
        }
      }
    };

    setInterval(() => void poll(), config.indodaxUserDataPollIntervalMs);
  }
}
