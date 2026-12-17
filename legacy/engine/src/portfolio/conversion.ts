import { Decimal } from 'decimal.js';
import type { MarketSnapshotsRepository } from '../db/repositories/marketSnapshotsRepository.js';
import type { ExchangeName } from '../shared/enums/exchange.js';
import { QUOTE_ASSET } from './constants.js';
import { fxRateService, type FxRateService } from './fxRate.service.js';

/** Converts amounts of any exchange asset into their USDT-equivalent value. */
export class CurrencyConverter {
  constructor(
    private readonly marketSnapshotsRepository: MarketSnapshotsRepository,
    private readonly fxRate: FxRateService = fxRateService,
  ) {}

  async toUsdt(exchange: ExchangeName, asset: string, amount: string): Promise<Decimal> {
    const amountD = new Decimal(amount);
    if (amountD.isZero()) return new Decimal(0);

    const quoteAsset = QUOTE_ASSET[exchange];
    const valueInQuote =
      asset === quoteAsset ? amountD : amountD.mul(await this.priceInQuote(exchange, asset, quoteAsset));

    if (quoteAsset === 'USDT') return valueInQuote;
    const idrPerUsdt = await this.fxRate.getIdrPerUsdt();
    return valueInQuote.div(idrPerUsdt);
  }

  /** Looks up the latest mid price for `asset` priced in `quoteAsset` from market snapshots. */
  private async priceInQuote(exchange: ExchangeName, asset: string, quoteAsset: string): Promise<Decimal> {
    const symbol =
      exchange === 'BINANCE'
        ? `${asset}${quoteAsset}`
        : `${asset.toLowerCase()}_${quoteAsset.toLowerCase()}`;

    const [snapshot] = await this.marketSnapshotsRepository.listBySymbol(exchange, symbol, 1);
    if (!snapshot) return new Decimal(0);

    return new Decimal(snapshot.bid).add(snapshot.ask).div(2);
  }
}
