import { Decimal } from 'decimal.js';
import { MainClient, WebsocketClient, WebsocketAPIClient, WS_KEY_MAP } from 'binance';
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

function decFromFilter(value: string | number): Decimal {
  return new Decimal(value);
}

export class BinanceExchange implements Exchange {
  private rest: MainClient;
  private ws: WebsocketClient;
  private wsApi: WebsocketAPIClient;
  private filtersCache = new Map<string, SymbolFilters>();
  private wsStatusCbs: ((connected: boolean) => void)[] = [];

  constructor() {
    const creds = {
      api_key: config.apiKey,
      api_secret: config.apiPrivateKey,
      testnet: config.useTestnet,
    };

    this.rest = new MainClient({ ...creds, beautifyResponses: true });
    this.ws = new WebsocketClient({ ...creds, beautify: true });
    this.wsApi = new WebsocketAPIClient({ ...creds, beautify: true });

    this.ws.on('open', () => {
      logger.info({ component: 'ws' }, 'websocket connection opened');
      this.wsStatusCbs.forEach((cb) => cb(true));
    });
    this.ws.on('reconnecting', () => {
      logger.warn({ component: 'ws' }, 'websocket reconnecting');
      this.wsStatusCbs.forEach((cb) => cb(false));
    });
    this.ws.on('reconnected', () => {
      logger.info({ component: 'ws' }, 'websocket reconnected');
      this.wsStatusCbs.forEach((cb) => cb(true));
    });
    this.ws.on('close', () => {
      logger.warn({ component: 'ws' }, 'websocket connection closed');
      this.wsStatusCbs.forEach((cb) => cb(false));
    });
    this.ws.on('exception', (err) => {
      logger.error({ component: 'ws', err }, 'websocket exception');
    });

    const wsApiClient = this.wsApi.getWSClient();
    wsApiClient.on('open', () => {
      logger.info({ component: 'ws-api' }, 'websocket API connection opened');
    });
    wsApiClient.on('exception', (err) => {
      logger.error({ component: 'ws-api', err }, 'websocket API exception');
    });
  }

  onWsStatus(cb: (connected: boolean) => void): void {
    this.wsStatusCbs.push(cb);
  }

  async getBalances(): Promise<Balance[]> {
    const account = await this.rest.getAccountInformation();
    return account.balances.map((b) => ({
      asset: b.asset,
      free: new Decimal(b.free),
      locked: new Decimal(b.locked),
    }));
  }

  async getSymbolFilters(symbol: string): Promise<SymbolFilters> {
    const cached = this.filtersCache.get(symbol);
    if (cached) return cached;

    const info = await this.rest.getExchangeInfo({ symbol });
    const symbolInfo = info.symbols.find((s) => s.symbol === symbol);
    if (!symbolInfo) {
      throw new Error(`Symbol ${symbol} not found in exchange info`);
    }

    let tickSize = new Decimal('0.00000001');
    let stepSize = new Decimal('0.00000001');
    let minQty = new Decimal(0);
    let minNotional = new Decimal(0);

    for (const filter of symbolInfo.filters) {
      switch (filter.filterType) {
        case 'PRICE_FILTER':
          tickSize = decFromFilter(filter.tickSize);
          break;
        case 'LOT_SIZE':
          stepSize = decFromFilter(filter.stepSize);
          minQty = decFromFilter(filter.minQty);
          break;
        case 'NOTIONAL':
        case 'MIN_NOTIONAL':
          minNotional = decFromFilter((filter as { minNotional: string }).minNotional);
          break;
      }
    }

    const filters: SymbolFilters = { symbol, tickSize, stepSize, minNotional, minQty };
    this.filtersCache.set(symbol, filters);
    return filters;
  }

  /** Round price/qty to the symbol's tick/step size, rounding toward the maker side. */
  async roundOrder(intent: OrderIntent): Promise<{ price: Decimal; qty: Decimal }> {
    const filters = await this.getSymbolFilters(intent.symbol);

    const roundToStep = (value: Decimal, step: Decimal, mode: Decimal.Rounding): Decimal => {
      if (step.isZero()) return value;
      return value.dividedBy(step).toDecimalPlaces(0, mode).times(step);
    };

    // BUY: round price down (don't overpay / don't cross ask). SELL: round price up (don't undersell / don't cross bid).
    const priceRoundMode = intent.side === 'BUY' ? Decimal.ROUND_DOWN : Decimal.ROUND_UP;
    const price = roundToStep(intent.price, filters.tickSize, priceRoundMode);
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

    return { price, qty };
  }

  async placeMakerOrder(intent: OrderIntent): Promise<ExchangeOrder> {
    const { price, qty } = await this.roundOrder(intent);

    const result = await this.rest.submitNewOrder({
      symbol: intent.symbol,
      side: intent.side,
      type: 'LIMIT_MAKER',
      price: price.toNumber(),
      quantity: qty.toNumber(),
      newClientOrderId: intent.clientOrderId,
    });

    logger.info(
      {
        component: 'order',
        clientOrderId: intent.clientOrderId,
        symbol: intent.symbol,
        side: intent.side,
        price: price.toString(),
        qty: qty.toString(),
      },
      'placed LIMIT_MAKER order',
    );

    const r = result as unknown as {
      orderId: number;
      status: OrderStatus;
      price: string;
      origQty: string;
      executedQty: string;
    };

    return {
      symbol: intent.symbol,
      side: intent.side,
      price,
      qty,
      executedQty: new Decimal(r.executedQty ?? '0'),
      clientOrderId: intent.clientOrderId,
      orderId: r.orderId,
      status: r.status ?? 'NEW',
      type: 'LIMIT_MAKER',
    };
  }

  async cancelOrder(symbol: string, clientOrderId: string): Promise<void> {
    await this.rest.cancelOrder({ symbol, origClientOrderId: clientOrderId });
    logger.info({ component: 'order', symbol, clientOrderId }, 'cancelled order');
  }

  async cancelAllOrders(symbol: string): Promise<void> {
    const open = await this.getOpenOrders(symbol);
    if (open.length === 0) return;
    await this.rest.cancelAllSymbolOrders({ symbol });
    logger.info({ component: 'order', symbol, count: open.length }, 'cancelled all open orders');
  }

  async getOpenOrders(symbol: string): Promise<ExchangeOrder[]> {
    const orders = await this.rest.getOpenOrders({ symbol });
    return orders.map((o) => ({
      symbol: o.symbol,
      side: o.side,
      price: new Decimal(o.price),
      qty: new Decimal(o.origQty),
      executedQty: new Decimal(o.executedQty),
      clientOrderId: o.clientOrderId,
      orderId: o.orderId,
      status: o.status,
      type: o.type,
    }));
  }

  async getTickers24hr(): Promise<Ticker24hr[]> {
    const tickers = await this.rest.get24hrChangeStatistics();
    const list = Array.isArray(tickers) ? tickers : [tickers];
    return list.map((t) => {
      const full = t as {
        symbol: string;
        bidPrice?: string;
        askPrice?: string;
        volume?: string;
        priceChangePercent?: string;
        count?: number;
      };
      return {
        symbol: full.symbol,
        bidPrice: new Decimal(full.bidPrice ?? '0'),
        askPrice: new Decimal(full.askPrice ?? '0'),
        volume: new Decimal(full.volume ?? '0'),
        priceChangePercent: new Decimal(full.priceChangePercent ?? '0'),
        tradeCount: new Decimal(full.count ?? 0),
      };
    });
  }

  async getOrderbookDepth(symbol: string, limit = 20): Promise<OrderbookDepth> {
    const book = await this.rest.getOrderBook({ symbol, limit: limit as 20 });
    const toLevels = (levels: [string, string][]): { price: Decimal; qty: Decimal }[] =>
      levels.map(([price, qty]) => ({ price: new Decimal(price), qty: new Decimal(qty) }));
    return {
      bids: toLevels(book.bids as [string, string][]),
      asks: toLevels(book.asks as [string, string][]),
    };
  }

  async subscribeMarket(symbols: string[], cb: MarketCb): Promise<void> {
    this.ws.on('formattedMessage', (msg) => {
      if (Array.isArray(msg)) return;
      if (msg.eventType !== 'bookTicker') return;
      if (!symbols.includes(msg.symbol)) return;
      cb({
        symbol: msg.symbol,
        bestBid: new Decimal(msg.bidPrice),
        bestAsk: new Decimal(msg.askPrice),
        ts: msg.eventTime ?? Date.now(),
      });
    });

    for (const symbol of symbols) {
      await this.ws.subscribeSpotSymbolBookTicker(symbol);
    }
  }

  async subscribeUserData(cb: ExecutionCb): Promise<void> {
    this.wsApi.getWSClient().on('formattedUserDataMessage', (msg) => {
      if (msg.eventType !== 'executionReport') return;
      const event: ExecutionReportEvent = {
        symbol: msg.symbol,
        side: msg.side,
        clientOrderId: msg.newClientOrderId || msg.originalClientOrderId,
        orderId: msg.orderId,
        status: msg.orderStatus,
        price: new Decimal(msg.price),
        qty: new Decimal(msg.quantity),
        lastExecutedQty: new Decimal(msg.lastTradeQuantity ?? 0),
        lastExecutedPrice: new Decimal(msg.lastTradePrice ?? 0),
        commission: new Decimal(msg.commission ?? 0),
        commissionAsset: msg.commissionAsset ?? null,
        isMaker: msg.isMaker ?? false,
        tradeTime: msg.tradeTime ?? Date.now(),
      };
      cb(event);
    });

    // Spot user data streams now go through the WS API (userDataStream.subscribe) with
    // Ed25519 session auth, since the legacy listenKey REST endpoint (/api/v3/userDataStream)
    // has been removed on testnet (returns 410 Gone).
    await this.wsApi.subscribeUserDataStream(WS_KEY_MAP.mainWSAPI);
  }
}
