import { Decimal } from 'decimal.js';
import type { ExchangeName } from '../shared/enums/exchange.js';
import type { ExchangeTicker, OrderBook } from '../shared/types/exchange.js';
import type { NewMarketSnapshot } from '../db/schema/index.js';

function sumDepth(levels: { quantity: string }[]): Decimal {
  return levels.reduce((sum, level) => sum.add(level.quantity), new Decimal(0));
}

export function buildSnapshot(
  exchange: ExchangeName,
  symbol: string,
  orderBook: OrderBook,
  ticker: ExchangeTicker,
  snapshotTime: Date,
): NewMarketSnapshot {
  const bestBid = new Decimal(orderBook.bids[0]?.price ?? '0');
  const bestAsk = new Decimal(orderBook.asks[0]?.price ?? '0');
  const spread = bestAsk.sub(bestBid);

  const bidDepth = sumDepth(orderBook.bids);
  const askDepth = sumDepth(orderBook.asks);
  const totalDepth = bidDepth.add(askDepth);
  const imbalance = totalDepth.isZero() ? new Decimal(0) : bidDepth.sub(askDepth).div(totalDepth);

  const high = new Decimal(ticker.highPrice);
  const low = new Decimal(ticker.lowPrice);
  const last = new Decimal(ticker.lastPrice);
  const volatility = last.isZero() ? new Decimal(0) : high.sub(low).div(last);

  return {
    exchange,
    symbol,
    bid: bestBid.toFixed(8),
    ask: bestAsk.toFixed(8),
    spread: spread.toFixed(8),
    volume24h: ticker.volume,
    volatility: volatility.toFixed(8),
    bidDepth: bidDepth.toFixed(8),
    askDepth: askDepth.toFixed(8),
    imbalance: imbalance.toFixed(8),
    snapshotTime,
  };
}
