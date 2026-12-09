import type { Ranking } from '../db/schema/index.js';
import type { RankingsRepository } from '../db/repositories/rankingsRepository.js';

export class RankingBoardService {
  constructor(private readonly repository: RankingsRepository) {}

  async listTop(limit = 20): Promise<Ranking[]> {
    return this.repository.listTop(limit);
  }
}
