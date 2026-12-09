import http from 'http';
import { logger } from './logger.js';

export const metrics = {
  ordersPlaced: 0,
  ordersFilled: 0,
  ordersCancelled: 0,
  cyclesTotal: 0,
  errorsTotal: 0,
  wsConnected: 0,
  lastOrderLatencyMs: 0,
};

export interface DynamicMetrics {
  pnlNet(): Promise<number>;
  openOrders(): number;
  inventoryQuote(): Promise<number>;
  openPositions(): number;
  activeExposureQuote(): Promise<number>;
  finalScoreTop(): number;
}

export function startMetricsServer(port: number, dynamic: DynamicMetrics): http.Server {
  const server = http.createServer(async (req, res) => {
    if (req.url !== '/metrics') {
      res.writeHead(404);
      res.end();
      return;
    }

    let pnlNet = 0;
    let inventoryQuote = 0;
    let activeExposureQuote = 0;
    try {
      pnlNet = await dynamic.pnlNet();
      inventoryQuote = await dynamic.inventoryQuote();
      activeExposureQuote = await dynamic.activeExposureQuote();
    } catch (err) {
      logger.warn({ component: 'metrics', err }, 'failed to compute dynamic metrics');
    }

    const lines = [
      `# TYPE bot_pnl_net gauge`,
      `bot_pnl_net ${pnlNet}`,
      `# TYPE bot_fill_rate gauge`,
      `bot_fill_rate ${metrics.ordersPlaced > 0 ? metrics.ordersFilled / metrics.ordersPlaced : 0}`,
      `# TYPE bot_open_orders gauge`,
      `bot_open_orders ${dynamic.openOrders()}`,
      `# TYPE bot_inventory_quote gauge`,
      `bot_inventory_quote ${inventoryQuote}`,
      `# TYPE bot_open_positions gauge`,
      `bot_open_positions ${dynamic.openPositions()}`,
      `# TYPE bot_active_exposure_quote gauge`,
      `bot_active_exposure_quote ${activeExposureQuote}`,
      `# TYPE bot_final_score_top gauge`,
      `bot_final_score_top ${dynamic.finalScoreTop()}`,
      `# TYPE bot_ws_connected gauge`,
      `bot_ws_connected ${metrics.wsConnected}`,
      `# TYPE bot_order_latency_ms gauge`,
      `bot_order_latency_ms ${metrics.lastOrderLatencyMs}`,
      `# TYPE bot_cycles_total counter`,
      `bot_cycles_total ${metrics.cyclesTotal}`,
      `# TYPE bot_errors_total counter`,
      `bot_errors_total ${metrics.errorsTotal}`,
      '',
    ];

    res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4' });
    res.end(lines.join('\n'));
  });

  server.listen(port, () => {
    logger.info({ component: 'metrics', port }, 'metrics server listening');
  });

  return server;
}
