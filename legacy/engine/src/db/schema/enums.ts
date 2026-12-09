import { pgEnum } from 'drizzle-orm/pg-core';
import { ORDER_STATUSES } from '../../shared/enums/orderStatus.js';
import { ORDER_SIDES } from '../../shared/enums/orderSide.js';
import { POSITION_STATUSES } from '../../shared/enums/positionStatus.js';
import { EXCHANGES } from '../../shared/enums/exchange.js';
import { SYSTEM_EVENT_LEVELS } from '../../shared/enums/systemEventLevel.js';
import { EXCHANGE_HEALTH_STATUSES } from '../../shared/enums/exchangeHealthStatus.js';
import { RECONCILIATION_STATUSES } from '../../shared/enums/reconciliationStatus.js';
import { TRADING_MODES } from '../../shared/enums/tradingMode.js';

export const exchangeEnum = pgEnum('exchange', EXCHANGES);
export const tradingModeEnum = pgEnum('trading_mode', TRADING_MODES);
export const orderSideEnum = pgEnum('order_side', ORDER_SIDES);
export const orderStatusEnum = pgEnum('order_status', ORDER_STATUSES);
export const positionStatusEnum = pgEnum('position_status', POSITION_STATUSES);
export const systemEventLevelEnum = pgEnum('system_event_level', SYSTEM_EVENT_LEVELS);
export const exchangeHealthStatusEnum = pgEnum('exchange_health_status', EXCHANGE_HEALTH_STATUSES);
export const reconciliationStatusEnum = pgEnum('reconciliation_status', RECONCILIATION_STATUSES);
