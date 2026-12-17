import { Decimal } from 'decimal.js';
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
} from '../../shared/types/exchange.js';
import type { ExchangeName } from '../../shared/enums/exchange.js';
import type { OrderSide } from '../../shared/enums/orderSide.js';
import { IndodaxClient } from './indodaxClient.js';

interface IndodaxPair {
  id: string;
  ticker_id: string;
  symbol: string;
  base_currency: string;
  traded_currency: string;
  volume_precision: number;
  price_round: number;
  trade_min_base_currency: number;
  is_maintenance: number;
}

interface IndodaxDepthResponse {
  buy: [string, string][];
  sell: [string, string][];
}

/** TradingView history_v2 candle: numeric OHLC, second-precision Time, string Volume. */
interface IndodaxKline {
  Time: number;
  Open: number;
  High: number;
  Low: number;
  Close: number;
  Volume: string;
}

/** Maps our kline intervals onto Indodax's `tf` parameter (TradingView resolution codes). */
const INDODAX_TF: Record<KlineInterval, string> = {
  '1m': '1',
  '5m': '5',
  '15m': '15',
  '1h': '60',
  '4h': '240',
  '1d': '1D',
};

/** Interval length in seconds (used to derive the `from` window and each candle's close time). */
const INTERVAL_SECONDS: Record<KlineInterval, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
};

interface IndodaxTickerResponse {
  ticker: {
    last: string;
    high: string;
    low: string;
    [key: string]: string | number;
  };
}

interface IndodaxGetInfoResponse {
  balance: Record<string, string>;
  balance_hold: Record<string, string>;
}

interface IndodaxTradeResponse {
  order_id: string | number;
  price: string;
}

interface IndodaxOrder {
  order_id: string | number;
  status: string;
  type: string;
  order_rp?: string;
  remain_rp?: string;
  [key: string]: string | number | undefined;
}

interface IndodaxGetOrderResponse {
  order: IndodaxOrder;
}

function tickSizeFromRound(priceRound: number): string {
  return priceRound > 0 ? `0.${'0'.repeat(priceRound - 1)}1` : '1';
}

/**
 * Indodax's `/api/pairs` reports `volume_precision = 0` for ALL pairs (BTC, ETH, SOL, DOGE, ...),
 * so it cannot be used as a LOT_SIZE step the way Binance's stepSize is — doing so floored every
 * sub-1 quantity (e.g. 0.0007 BTC) down to 0 and silently blocked Indodax entries. The real lower
 * bound is `trade_min_base_currency` (min IDR notional, enforced via minNotional), and Indodax
 * accepts up to 8 decimal places on the traded-coin amount, so we use a fine fixed step here.
 */
const INDODAX_QUANTITY_STEP = '0.00000001';

export class IndodaxExchange implements Exchange {
  readonly name: ExchangeName = 'INDODAX';

  private readonly client: IndodaxClient;

  constructor() {
    this.client = new IndodaxClient();
  }

  async ping(): Promise<boolean> {
    await this.client.privatePost<IndodaxGetInfoResponse>('getInfo');
    return true;
  }

  async getBalances(): Promise<ExchangeBalance[]> {
    const info = await this.client.privatePost<IndodaxGetInfoResponse>('getInfo');
    return Object.entries(info.balance).map(([asset, free]) => ({
      asset: asset.toUpperCase(),
      free,
      locked: info.balance_hold[asset] ?? '0',
    }));
  }

  async getMarkets(): Promise<ExchangeMarket[]> {
    const pairs = await this.client.publicGet<IndodaxPair[]>('/api/pairs');
    return pairs.map((p) => ({
      symbol: p.ticker_id,
      baseAsset: p.traded_currency.toUpperCase(),
      quoteAsset: p.base_currency.toUpperCase(),
      status: p.is_maintenance === 0 ? 'TRADING' : 'BREAK',
      tickSize: tickSizeFromRound(p.price_round),
      stepSize: INDODAX_QUANTITY_STEP,
      minNotional: p.trade_min_base_currency.toString(),
    }));
  }

  async getKlines(symbol: string, interval: KlineInterval, limit = 500): Promise<Kline[]> {
    const tf = INDODAX_TF[interval];
    const intervalSec = INTERVAL_SECONDS[interval];
    const pair = symbol.replace('_', '').toUpperCase();
    const to = Math.floor(Date.now() / 1000);
    const from = to - limit * intervalSec;
    const rows = await this.client.publicGet<IndodaxKline[]>(
      `/tradingview/history_v2?symbol=${pair}&tf=${tf}&from=${from}&to=${to}`,
    );
    return rows.map((r) => ({
      openTime: r.Time * 1000,
      open: r.Open.toString(),
      high: r.High.toString(),
      low: r.Low.toString(),
      close: r.Close.toString(),
      volume: r.Volume,
      closeTime: (r.Time + intervalSec) * 1000 - 1,
    }));
  }

  async getOrderBook(symbol: string, limit = 10): Promise<OrderBook> {
    const depthPair = symbol.replace('_', '');
    const depth = await this.client.publicGet<IndodaxDepthResponse>(`/api/depth/${depthPair}`);
    // J3: Indodax returns the full book; cap to `limit` levels so depth/liquidity is measured on the
    // same top-of-book basis as Binance (otherwise Indodax depth is inflated and ranks unfairly high).
    return {
      symbol,
      bids: depth.buy.slice(0, limit).map(([price, quantity]) => ({ price, quantity })),
      asks: depth.sell.slice(0, limit).map(([price, quantity]) => ({ price, quantity })),
    };
  }

  async getTicker(symbol: string): Promise<ExchangeTicker> {
    const [tradedCurrency] = symbol.split('_');
    if (!tradedCurrency) {
      throw new Error(`invalid Indodax pair symbol: ${symbol}`);
    }
    const tickerPair = symbol.replace('_', '');
    const response = await this.client.publicGet<IndodaxTickerResponse>(
      `/api/ticker/${tickerPair}`,
    );
    return {
      symbol,
      lastPrice: response.ticker.last,
      highPrice: response.ticker.high,
      lowPrice: response.ticker.low,
      volume: (response.ticker[`vol_${tradedCurrency}`] ?? '0').toString(),
    };
  }

  async placeOrder(params: PlaceOrderParams): Promise<PlacedOrder> {
    if (!params.price) {
      throw new Error('price is required for Indodax orders');
    }
    const [tradedCurrency, baseCurrency] = params.symbol.split('_');
    if (!tradedCurrency || !baseCurrency) {
      throw new Error(`invalid Indodax pair symbol: ${params.symbol}`);
    }

    const amountParam =
      params.side === 'BUY'
        ? { [baseCurrency]: new Decimal(params.price).mul(params.quantity).toFixed(0) }
        : { [tradedCurrency]: params.quantity };

    const result = await this.client.privatePost<IndodaxTradeResponse>('trade', {
      pair: params.symbol,
      type: params.side.toLowerCase(),
      price: params.price,
      ...amountParam,
    });

    return {
      exchangeOrderId: result.order_id.toString(),
      symbol: params.symbol,
      status: 'NEW',
      side: params.side,
      price: params.price,
      quantity: params.quantity,
    };
  }

  async cancelOrder(symbol: string, exchangeOrderId: string, side?: OrderSide): Promise<void> {
    if (!side) {
      throw new Error('side is required to cancel an Indodax order');
    }
    await this.client.privatePost('cancelOrder', {
      pair: symbol,
      order_id: exchangeOrderId,
      type: side.toLowerCase(),
    });
  }

  async getOrderStatus(symbol: string, exchangeOrderId: string): Promise<ExchangeOrderStatus> {
    const [tradedCurrency] = symbol.split('_');
    if (!tradedCurrency) {
      throw new Error(`invalid Indodax pair symbol: ${symbol}`);
    }

    const response = await this.client.privatePost<IndodaxGetOrderResponse>('getOrder', {
      pair: symbol,
      order_id: exchangeOrderId,
    });

    const order = response.order;
    const total = new Decimal((order[`order_${tradedCurrency}`] ?? '0').toString());
    const remaining = new Decimal((order[`remain_${tradedCurrency}`] ?? '0').toString());
    const filledQty = total.sub(remaining);

    // K2: derive the actual average fill price from the IDR actually spent/received, when available,
    // rather than assuming the limit price. order_rp/remain_rp are the order's IDR amounts.
    const orderRp = order.order_rp !== undefined ? new Decimal(order.order_rp) : undefined;
    const remainRp = order.remain_rp !== undefined ? new Decimal(order.remain_rp) : undefined;
    const filledRp = orderRp && remainRp ? orderRp.sub(remainRp) : undefined;
    const avgFillPrice =
      filledRp && filledQty.gt(0) ? filledRp.div(filledQty).toFixed(8) : undefined;

    return {
      status: order.status,
      filledQuantity: filledQty.toFixed(8),
      ...(avgFillPrice ? { avgFillPrice } : {}),
    };
  }
}
