import type { FastifyInstance } from 'fastify';
import { db } from '../db/client.js';
import { OrdersRepository } from '../db/repositories/ordersRepository.js';
import { PositionsRepository } from '../db/repositories/positionsRepository.js';
import { TradeJournalRepository } from '../db/repositories/tradeJournalRepository.js';
import { requireAuth } from '../portal/auth/auth.middleware.js';
import { NAV_ITEMS } from '../shared/constants/navItems.js';
import { QUOTE_ASSET } from '../portfolio/constants.js';
import type { ExchangeName } from '../shared/enums/exchange.js';
import { modeFromPaperFlag } from '../shared/enums/tradingMode.js';
import { SettingsRepository } from '../db/repositories/settingsRepository.js';
import { formatAmount, notionalValue } from '../shared/utils/money.js';

const TRADE_HISTORY_LIMIT = 50;

function quoteAssetFor(exchange: string): string {
  return QUOTE_ASSET[exchange as ExchangeName] ?? '';
}

export function registerPositionsRoutes(app: FastifyInstance): void {
  const positionsRepository = new PositionsRepository(db);
  const tradeJournalRepository = new TradeJournalRepository(db);
  const ordersRepository = new OrdersRepository(db);
  const settingsRepository = new SettingsRepository(db);

  app.get('/positions', { onRequest: requireAuth }, async (_request, reply) => {
    const settings = await settingsRepository.findLatest();
    const mode = modeFromPaperFlag(settings?.paperMode ?? true);
    const openPositions = await positionsRepository.listOpen(mode);
    return reply.view('positions.ejs', {
      navItems: NAV_ITEMS,
      activeNav: 'positions',
      positions: openPositions,
      paperMode: settings?.paperMode ?? true,
      autoRefresh: true,
    });
  });

  app.get('/trades', { onRequest: requireAuth }, async (_request, reply) => {
    const settings = await settingsRepository.findLatest();
    const mode = modeFromPaperFlag(settings?.paperMode ?? true);
    const closedPositions = (await positionsRepository.listClosed(mode)).slice(0, TRADE_HISTORY_LIMIT);
    const trades = await Promise.all(
      closedPositions.map(async (position) => ({
        position,
        journal: await tradeJournalRepository.findByPositionId(position.id),
        quoteAsset: quoteAssetFor(position.exchange),
        notional: formatAmount(notionalValue(position.entryPrice, position.quantity)),
      })),
    );
    const recentOrders = (await ordersRepository.listRecent(TRADE_HISTORY_LIMIT, mode)).map((order) => ({
      order,
      quoteAsset: quoteAssetFor(order.exchange),
      notional: formatAmount(notionalValue(order.price, order.quantity)),
    }));
    return reply.view('trades.ejs', {
      navItems: NAV_ITEMS,
      activeNav: 'trades',
      paperMode: settings?.paperMode ?? true,
      autoRefresh: true,
      trades,
      orders: recentOrders,
    });
  });
}
