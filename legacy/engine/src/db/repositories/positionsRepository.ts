import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../client.js';
import { positions, type NewPosition, type Position } from '../schema/index.js';
import type { PositionStatus } from '../../shared/enums/positionStatus.js';
import type { TradingMode } from '../../shared/enums/tradingMode.js';

const OPEN_STATUSES: PositionStatus[] = ['OPEN', 'PARTIAL', 'EXITING'];

export class PositionsRepository {
  constructor(private readonly db: Database) {}

  async create(values: NewPosition): Promise<Position> {
    const [row] = await this.db.insert(positions).values(values).returning();
    if (!row) throw new Error('Failed to create position');
    return row;
  }

  async findById(id: number): Promise<Position | undefined> {
    const [row] = await this.db.select().from(positions).where(eq(positions.id, id));
    return row;
  }

  async listByStatus(status: PositionStatus, mode?: TradingMode): Promise<Position[]> {
    return this.db
      .select()
      .from(positions)
      .where(
        mode
          ? and(eq(positions.status, status), eq(positions.mode, mode))
          : eq(positions.status, status),
      )
      .orderBy(desc(positions.createdAt));
  }

  async listOpen(mode?: TradingMode): Promise<Position[]> {
    return this.db
      .select()
      .from(positions)
      .where(
        mode
          ? and(inArray(positions.status, OPEN_STATUSES), eq(positions.mode, mode))
          : inArray(positions.status, OPEN_STATUSES),
      )
      .orderBy(desc(positions.createdAt));
  }

  async listClosed(mode?: TradingMode): Promise<Position[]> {
    return this.listByStatus('CLOSED', mode);
  }

  /**
   * Sums the frozen close-time USDT realized PnL across all closed positions for a mode, as a single
   * aggregate query. Replaces re-fetching and re-converting every closed position on each snapshot
   * (O(N) growth + FX revaluation of already-settled trades).
   */
  async sumRealizedPnlUsdt(mode: TradingMode): Promise<string> {
    const [row] = await this.db
      .select({ total: sql<string>`COALESCE(SUM(${positions.realizedPnlUsdt}), 0)` })
      .from(positions)
      .where(and(eq(positions.status, 'CLOSED'), eq(positions.mode, mode)));
    return row?.total ?? '0';
  }

  async update(id: number, values: Partial<NewPosition>): Promise<Position | undefined> {
    const [row] = await this.db
      .update(positions)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(positions.id, id))
      .returning();
    return row;
  }
}
