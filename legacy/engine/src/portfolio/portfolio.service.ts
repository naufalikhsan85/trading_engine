import { Decimal } from 'decimal.js';
import type { Exchange } from '../exchange/exchange.interface.js';
import type { MarketSnapshotsRepository } from '../db/repositories/marketSnapshotsRepository.js';
import type { PositionsRepository } from '../db/repositories/positionsRepository.js';
import type { PortfolioSnapshotsRepository } from '../db/repositories/portfolioSnapshotsRepository.js';
import type { SettingsRepository } from '../db/repositories/settingsRepository.js';
import type { PortfolioSnapshot } from '../db/schema/index.js';
import { logger } from '../shared/utils/logger.js';
import { modeFromPaperFlag } from '../shared/enums/tradingMode.js';
import { CurrencyConverter } from './conversion.js';
import { QUOTE_ASSET } from './constants.js';

const DEFAULT_ACTIVE_CAPITAL_PCT = 50;
const DEFAULT_RESERVE_CAPITAL_PCT = 50;

export class PortfolioService {
  private readonly converter: CurrencyConverter;

  constructor(
    private readonly exchanges: Exchange[],
    private readonly marketSnapshotsRepository: MarketSnapshotsRepository,
    private readonly positionsRepository: PositionsRepository,
    private readonly portfolioSnapshotsRepository: PortfolioSnapshotsRepository,
    private readonly settingsRepository: SettingsRepository,
    private readonly paperStartingCapital: number,
  ) {
    this.converter = new CurrencyConverter(this.marketSnapshotsRepository);
  }

  /**
   * T044-T045: compute total equity (USDT-equivalent) and persist a portfolio snapshot for the
   * active mode. Paper mode uses a self-contained virtual ledger (starting capital + PnL); live
   * mode reads real exchange balances.
   */
  async computeAndStoreSnapshot(now: Date): Promise<PortfolioSnapshot> {
    const settings = await this.settingsRepository.findLatest();
    const mode = modeFromPaperFlag(settings?.paperMode ?? true);

    const openPositions = await this.positionsRepository.listOpen(mode);
    let unrealizedPnl = new Decimal(0);
    for (const position of openPositions) {
      unrealizedPnl = unrealizedPnl.add(
        await this.converter.toUsdt(position.exchange, QUOTE_ASSET[position.exchange], position.unrealizedPnl),
      );
    }

    // Realized PnL is the sum of each position's USDT value frozen at close time (single aggregate
    // query). This is stable against later FX moves and does not grow O(N) per snapshot.
    const realizedPnl = new Decimal(await this.positionsRepository.sumRealizedPnlUsdt(mode));

    const totalEquity =
      mode === 'PAPER'
        ? // Virtual ledger: starting capital + realized (closed) + unrealized (open). Stable, never
          // reads real exchange balances.
          new Decimal(this.paperStartingCapital).add(realizedPnl).add(unrealizedPnl)
        : // Live: real exchange balances already reflect held assets and realized cash flows.
          await this.liveEquity();

    const activeCapitalPct = settings ? Number(settings.activeCapitalPct) : DEFAULT_ACTIVE_CAPITAL_PCT;
    const reserveCapitalPct = settings
      ? Number(settings.reserveCapitalPct)
      : DEFAULT_RESERVE_CAPITAL_PCT;

    return this.portfolioSnapshotsRepository.create({
      mode,
      totalEquity: totalEquity.toFixed(8),
      activeCapital: totalEquity.mul(activeCapitalPct).div(100).toFixed(8),
      reserveCapital: totalEquity.mul(reserveCapitalPct).div(100).toFixed(8),
      realizedPnl: realizedPnl.toFixed(8),
      unrealizedPnl: unrealizedPnl.toFixed(8),
      snapshotTime: now,
    });
  }

  /** Sums real exchange balances (USDT-equivalent) across all configured exchanges. */
  private async liveEquity(): Promise<Decimal> {
    let totalEquity = new Decimal(0);
    for (const exchange of this.exchanges) {
      try {
        const balances = await exchange.getBalances();
        for (const balance of balances) {
          const total = new Decimal(balance.free).add(balance.locked).toFixed(8);
          totalEquity = totalEquity.add(await this.converter.toUsdt(exchange.name, balance.asset, total));
        }
      } catch (err) {
        logger.error({ err, exchange: exchange.name }, 'Portfolio: failed to fetch balances');
      }
    }
    return totalEquity;
  }
}
