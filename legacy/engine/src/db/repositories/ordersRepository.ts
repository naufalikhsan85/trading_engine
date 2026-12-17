import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Database } from '../client.js';
import { orders, type NewOrder, type Order } from '../schema/index.js';
import type { OrderStatus } from '../../shared/enums/orderStatus.js';
import type { OrderSide } from '../../shared/enums/orderSide.js';
import type { TradingMode } from '../../shared/enums/tradingMode.js';

/** Orders in these statuses are still awaiting a fill on the exchange. */
const OPEN_ORDER_STATUSES: OrderStatus[] = ['PENDING', 'PLACED', 'PARTIAL'];

export class OrdersRepository {
  constructor(private readonly db: Database) {}

  async create(values: NewOrder): Promise<Order> {
    const [row] = await this.db.insert(orders).values(values).returning();
    if (!row) throw new Error('Failed to create order');
    return row;
  }

  async findById(id: number): Promise<Order | undefined> {
    const [row] = await this.db.select().from(orders).where(eq(orders.id, id));
    return row;
  }

  async findByExchangeOrderId(exchangeOrderId: string): Promise<Order | undefined> {
    const [row] = await this.db
      .select()
      .from(orders)
      .where(eq(orders.exchangeOrderId, exchangeOrderId));
    return row;
  }

  async listByStatus(status: OrderStatus): Promise<Order[]> {
    return this.db
      .select()
      .from(orders)
      .where(eq(orders.status, status))
      .orderBy(desc(orders.createdAt));
  }

  /** Orders still awaiting a fill (PENDING/PLACED/PARTIAL), optionally filtered by mode and side. */
  async listOpenBySide(side: OrderSide, mode?: TradingMode): Promise<Order[]> {
    return this.db
      .select()
      .from(orders)
      .where(
        mode
          ? and(inArray(orders.status, OPEN_ORDER_STATUSES), eq(orders.side, side), eq(orders.mode, mode))
          : and(inArray(orders.status, OPEN_ORDER_STATUSES), eq(orders.side, side)),
      );
  }

  async listRecent(limit: number, mode?: TradingMode): Promise<Order[]> {
    return this.db
      .select()
      .from(orders)
      .where(mode ? eq(orders.mode, mode) : undefined)
      .orderBy(desc(orders.createdAt))
      .limit(limit);
  }

  async update(id: number, values: Partial<NewOrder>): Promise<Order | undefined> {
    const [row] = await this.db
      .update(orders)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(orders.id, id))
      .returning();
    return row;
  }

  async updateStatus(
    id: number,
    status: OrderStatus,
    filledQuantity?: string,
  ): Promise<Order | undefined> {
    const [row] = await this.db
      .update(orders)
      .set({
        status,
        ...(filledQuantity !== undefined ? { filledQuantity } : {}),
        updatedAt: new Date(),
      })
      .where(eq(orders.id, id))
      .returning();
    return row;
  }
}
