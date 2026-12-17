import { describe, expect, it } from 'vitest';
import { BootRecoveryService } from './bootRecovery.service.js';
import type { Exchange } from '../exchange/exchange.interface.js';
import type { OrdersRepository } from '../db/repositories/ordersRepository.js';
import type { Order } from '../db/schema/index.js';
import type { ExchangeOrderStatus } from '../shared/types/exchange.js';

function makeOrder(overrides: Partial<Order>): Order {
  return {
    id: 1,
    mode: 'LIVE',
    exchange: 'BINANCE',
    exchangeOrderId: null,
    clientOrderId: 'aoh_test',
    symbol: 'BNBUSDT',
    side: 'BUY',
    price: '600',
    quantity: '1',
    filledQuantity: '0',
    status: 'PENDING',
    metadataJson: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Order;
}

interface Recorded {
  updates: { id: number; values: Record<string, unknown> }[];
  statuses: { id: number; status: string }[];
}

function fakeRepo(pending: Order[]): { repo: OrdersRepository; recorded: Recorded } {
  const recorded: Recorded = { updates: [], statuses: [] };
  const repo = {
    listByStatus: async () => pending,
    update: async (id: number, values: Record<string, unknown>) => {
      recorded.updates.push({ id, values });
      return undefined;
    },
    updateStatus: async (id: number, status: string) => {
      recorded.statuses.push({ id, status });
      return undefined;
    },
  } as unknown as OrdersRepository;
  return { repo, recorded };
}

function fakeBinance(lookup: (clientId: string) => ExchangeOrderStatus | undefined): Exchange {
  return {
    name: 'BINANCE',
    getOrderByClientId: async (_symbol: string, clientId: string) => lookup(clientId),
  } as unknown as Exchange;
}

describe('BootRecoveryService', () => {
  it('links an orphan order found on the exchange and sets it PLACED for OrderTracking', async () => {
    const order = makeOrder({ id: 10, clientOrderId: 'aoh_found' });
    const { repo, recorded } = fakeRepo([order]);
    const exchange = fakeBinance((id) =>
      id === 'aoh_found' ? { status: 'NEW', filledQuantity: '0', exchangeOrderId: '999' } : undefined,
    );

    await new BootRecoveryService([exchange], repo).recover();

    expect(recorded.updates).toEqual([{ id: 10, values: { exchangeOrderId: '999', status: 'PLACED' } }]);
    expect(recorded.statuses).toEqual([]);
  });

  it('marks a PENDING order FAILED when the exchange never received it', async () => {
    const order = makeOrder({ id: 11, clientOrderId: 'aoh_missing' });
    const { repo, recorded } = fakeRepo([order]);
    const exchange = fakeBinance(() => undefined);

    await new BootRecoveryService([exchange], repo).recover();

    expect(recorded.statuses).toEqual([{ id: 11, status: 'FAILED' }]);
    expect(recorded.updates).toEqual([]);
  });

  it('fails a PENDING order with no client order id (cannot be recovered safely)', async () => {
    const order = makeOrder({ id: 12, clientOrderId: null });
    const { repo, recorded } = fakeRepo([order]);
    const exchange = fakeBinance(() => ({ status: 'NEW', filledQuantity: '0', exchangeOrderId: '1' }));

    await new BootRecoveryService([exchange], repo).recover();

    expect(recorded.statuses).toEqual([{ id: 12, status: 'FAILED' }]);
  });

  it('skips PAPER orders entirely', async () => {
    const order = makeOrder({ id: 13, mode: 'PAPER' });
    const { repo, recorded } = fakeRepo([order]);
    const exchange = fakeBinance(() => undefined);

    await new BootRecoveryService([exchange], repo).recover();

    expect(recorded.updates).toEqual([]);
    expect(recorded.statuses).toEqual([]);
  });
});
