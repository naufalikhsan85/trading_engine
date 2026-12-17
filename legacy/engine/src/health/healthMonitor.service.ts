import type { Exchange } from '../exchange/exchange.interface.js';
import type { ExchangeHealthRepository } from '../db/repositories/exchangeHealthRepository.js';
import type { SystemEventsRepository } from '../db/repositories/systemEventsRepository.js';
import type { TelegramService } from '../notifications/telegram.service.js';
import { logger } from '../shared/utils/logger.js';

const DEGRADED_LATENCY_MS = 2000;

/** T056: pings each configured exchange and records its availability/latency. */
export class HealthMonitorService {
  constructor(
    private readonly exchanges: Exchange[],
    private readonly exchangeHealthRepository: ExchangeHealthRepository,
    private readonly systemEventsRepository: SystemEventsRepository,
    private readonly telegram: TelegramService,
  ) {}

  async checkAll(now: Date): Promise<void> {
    for (const exchange of this.exchanges) {
      await this.checkExchange(exchange, now);
    }
  }

  private async checkExchange(exchange: Exchange, now: Date): Promise<void> {
    const start = Date.now();

    try {
      await exchange.ping();
      const latencyMs = Date.now() - start;
      const status = latencyMs > DEGRADED_LATENCY_MS ? 'DEGRADED' : 'HEALTHY';

      await this.exchangeHealthRepository.create({
        exchange: exchange.name,
        status,
        latencyMs,
        lastSuccess: now,
      });

      if (status === 'DEGRADED') {
        logger.warn({ exchange: exchange.name, latencyMs }, 'Exchange Degraded');
      }
    } catch (err) {
      const previous = await this.exchangeHealthRepository.findLatestByExchange(exchange.name);

      await this.exchangeHealthRepository.create({
        exchange: exchange.name,
        status: 'OFFLINE',
        latencyMs: null,
        lastSuccess: previous?.lastSuccess ?? null,
      });

      logger.error({ err, exchange: exchange.name }, 'Exchange Offline');
      await this.systemEventsRepository.create({
        level: 'ERROR',
        source: 'health-monitor',
        message: `Exchange ${exchange.name} is offline`,
        metadataJson: { error: err instanceof Error ? err.message : String(err) },
      });
      await this.telegram.sendMessage(`Exchange Offline: ${exchange.name} is unreachable`);
    }
  }
}
