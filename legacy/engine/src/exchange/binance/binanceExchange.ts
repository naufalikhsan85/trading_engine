import type { Exchange } from '../exchange.interface.js';
import type {
  ExchangeBalance,
  ExchangeMarket,
  ExchangeOrderStatus,
  ExchangeTicker,
  Kline,
  KlineInterval,
  OrderBook,
  PlaceOrderParams,
  PlacedOrder,
  StopLossOrderParams,
} from '../../shared/types/exchange.js';
import type { ExchangeName } from '../../shared/enums/exchange.js';
import type { OrderSide } from '../../shared/enums/orderSide.js';
import { BinanceClient, type BinanceClientOptions } from './binanceClient.js';

interface BinanceAccountResponse {
  balances: { asset: string; free: string; locked: string }[];
}

interface BinanceSymbolFilter {
  filterType: string;
  tickSize?: string;
  stepSize?: string;
  minNotional?: string;
}

interface BinanceSymbolInfo {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  status: string;
  filters: BinanceSymbolFilter[];
}

interface BinanceExchangeInfoResponse {
  symbols: BinanceSymbolInfo[];
}

interface BinanceDepthResponse {
  bids: [string, string][];
  asks: [string, string][];
}

interface BinanceTickerResponse {
  lastPrice: string;
  highPrice: string;
  lowPrice: string;
  volume: string;
}

/** Binance kline tuple: [openTime, open, high, low, close, volume, closeTime, ...rest]. */
type BinanceKline = [number, string, string, string, string, string, number, ...unknown[]];

interface BinanceOrderResponse {
  orderId: number;
  symbol: string;
  status: string;
  side: string;
  price: string;
  origQty: string;
  executedQty?: string;
  cummulativeQuoteQty?: string;
}

function findFilter(
  filters: BinanceSymbolFilter[],
  filterType: string,
): BinanceSymbolFilter | undefined {
  return filters.find((f) => f.filterType === filterType);
}

export class BinanceExchange implements Exchange {
  readonly name: ExchangeName = 'BINANCE';

  private readonly client: BinanceClient;

  constructor(options: BinanceClientOptions = {}) {
    this.client = new BinanceClient(options);
  }

  async ping(): Promise<boolean> {
    await this.client.signedRequest<BinanceAccountResponse>('GET', '/api/v3/account');
    return true;
  }

  async getBalances(): Promise<ExchangeBalance[]> {
    const account = await this.client.signedRequest<BinanceAccountResponse>(
      'GET',
      '/api/v3/account',
    );
    return account.balances.map((b) => ({
      asset: b.asset,
      free: b.free,
      locked: b.locked,
    }));
  }

  async getMarkets(): Promise<ExchangeMarket[]> {
    const info = await this.client.publicGet<BinanceExchangeInfoResponse>('/api/v3/exchangeInfo');
    return info.symbols
      .filter((s) => s.status === 'TRADING')
      .map((s) => {
        const priceFilter = findFilter(s.filters, 'PRICE_FILTER');
        const lotSizeFilter = findFilter(s.filters, 'LOT_SIZE');
        const notionalFilter =
          findFilter(s.filters, 'MIN_NOTIONAL') ?? findFilter(s.filters, 'NOTIONAL');
        return {
          symbol: s.symbol,
          baseAsset: s.baseAsset,
          quoteAsset: s.quoteAsset,
          status: s.status,
          tickSize: priceFilter?.tickSize ?? '0',
          stepSize: lotSizeFilter?.stepSize ?? '0',
          minNotional: notionalFilter?.minNotional ?? '0',
        };
      });
  }

  async getOrderBook(symbol: string, limit = 10): Promise<OrderBook> {
    const depth = await this.client.publicGet<BinanceDepthResponse>('/api/v3/depth', {
      symbol,
      limit: limit.toString(),
    });
    return {
      symbol,
      bids: depth.bids.map(([price, quantity]) => ({ price, quantity })),
      asks: depth.asks.map(([price, quantity]) => ({ price, quantity })),
    };
  }

  async getTicker(symbol: string): Promise<ExchangeTicker> {
    const ticker = await this.client.publicGet<BinanceTickerResponse>('/api/v3/ticker/24hr', {
      symbol,
    });
    return {
      symbol,
      lastPrice: ticker.lastPrice,
      highPrice: ticker.highPrice,
      lowPrice: ticker.lowPrice,
      volume: ticker.volume,
    };
  }

  async getKlines(symbol: string, interval: KlineInterval, limit = 500): Promise<Kline[]> {
    // Binance kline rows: [openTime, open, high, low, close, volume, closeTime, ...].
    const rows = await this.client.publicGet<BinanceKline[]>('/api/v3/klines', {
      symbol,
      interval,
      limit: limit.toString(),
    });
    return rows.map((r) => ({
      openTime: Number(r[0]),
      open: r[1],
      high: r[2],
      low: r[3],
      close: r[4],
      volume: r[5],
      closeTime: Number(r[6]),
    }));
  }

  async placeOrder(params: PlaceOrderParams): Promise<PlacedOrder> {
    const requestParams: Record<string, string> = {
      symbol: params.symbol,
      side: params.side,
      type: params.type,
      quantity: params.quantity,
    };
    if (params.type === 'LIMIT') {
      if (!params.price) {
        throw new Error('price is required for LIMIT orders');
      }
      requestParams['price'] = params.price;
      requestParams['timeInForce'] = 'GTC';
    }
    if (params.clientOrderId) {
      requestParams['newClientOrderId'] = params.clientOrderId;
    }

    const order = await this.client.signedRequest<BinanceOrderResponse>(
      'POST',
      '/api/v3/order',
      requestParams,
    );
    return {
      exchangeOrderId: order.orderId.toString(),
      symbol: order.symbol,
      status: order.status,
      side: order.side as OrderSide,
      price: order.price,
      quantity: order.origQty,
    };
  }

  /** Places a STOP_LOSS_LIMIT SELL the exchange holds and triggers on its own (protects when bot is offline). */
  async placeStopLossOrder(params: StopLossOrderParams): Promise<PlacedOrder> {
    const requestParams: Record<string, string> = {
      symbol: params.symbol,
      side: 'SELL',
      type: 'STOP_LOSS_LIMIT',
      quantity: params.quantity,
      stopPrice: params.stopPrice,
      price: params.limitPrice,
      timeInForce: 'GTC',
    };
    if (params.clientOrderId) {
      requestParams['newClientOrderId'] = params.clientOrderId;
    }
    const order = await this.client.signedRequest<BinanceOrderResponse>('POST', '/api/v3/order', requestParams);
    return {
      exchangeOrderId: order.orderId.toString(),
      symbol: order.symbol,
      status: order.status,
      side: 'SELL',
      price: order.price,
      quantity: order.origQty,
    };
  }

  async cancelOrder(symbol: string, exchangeOrderId: string, _side?: OrderSide): Promise<void> {
    await this.client.signedRequest<BinanceOrderResponse>('DELETE', '/api/v3/order', {
      symbol,
      orderId: exchangeOrderId,
    });
  }

  async getOrderStatus(symbol: string, exchangeOrderId: string): Promise<ExchangeOrderStatus> {
    const order = await this.client.signedRequest<BinanceOrderResponse>('GET', '/api/v3/order', {
      symbol,
      orderId: exchangeOrderId,
    });
    return toOrderStatus(order);
  }

  async getOrderByClientId(symbol: string, clientOrderId: string): Promise<ExchangeOrderStatus | undefined> {
    try {
      const order = await this.client.signedRequest<BinanceOrderResponse>('GET', '/api/v3/order', {
        symbol,
        origClientOrderId: clientOrderId,
      });
      return toOrderStatus(order);
    } catch {
      // Binance returns -2013 "Order does not exist" when the order was never placed.
      return undefined;
    }
  }
}

/** Maps a Binance order response onto our status shape, deriving the average fill price when filled. */
function toOrderStatus(order: BinanceOrderResponse): ExchangeOrderStatus {
  const executed = order.executedQty ?? '0';
  const quoteSpent = order.cummulativeQuoteQty;
  const avgFillPrice =
    quoteSpent && Number(executed) > 0 ? (Number(quoteSpent) / Number(executed)).toString() : undefined;
  return {
    status: order.status,
    filledQuantity: executed,
    exchangeOrderId: order.orderId.toString(),
    ...(avgFillPrice ? { avgFillPrice } : {}),
  };
}
