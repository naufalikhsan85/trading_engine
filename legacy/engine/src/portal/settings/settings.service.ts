import { SettingsRepository } from '../../db/repositories/settingsRepository.js';
import type { NewSettings, Settings } from '../../db/schema/index.js';

const DEFAULT_SETTINGS: NewSettings = {
  activeCapitalPct: '50',
  reserveCapitalPct: '50',
  minScore: '70',
  minConfidence: '60',
  dailyStopLoss: '1',
  weeklyStopLoss: '3',
  monthlyStopLoss: '5',
  maxPairExposure: '20',
  maxActiveExposure: '50',
  maxOpenPositions: 3,
  paperMode: true,
};

export class SettingsService {
  constructor(private readonly repo: SettingsRepository) {}

  async getOrCreate(): Promise<Settings> {
    const existing = await this.repo.findLatest();
    if (existing) return existing;
    return this.repo.create(DEFAULT_SETTINGS);
  }

  async update(id: number, values: Partial<NewSettings>): Promise<Settings | undefined> {
    return this.repo.update(id, values);
  }
}
