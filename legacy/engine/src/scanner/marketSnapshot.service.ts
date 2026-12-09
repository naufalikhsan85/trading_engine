import type { MarketSnapshot } from '../db/schema/index.js';
import type { MarketSnapshotsRepository } from '../db/repositories/marketSnapshotsRepository.js';

export class MarketSnapshotService {
  constructor(private readonly repository: MarketSnapshotsRepository) {}

  async listRecent(limit = 50): Promise<MarketSnapshot[]> {
    return this.repository.listRecent(limit);
  }
}
