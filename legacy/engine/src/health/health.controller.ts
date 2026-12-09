import type { FastifyInstance } from 'fastify';
import { apiSuccess } from '../shared/types/api.js';
import { HealthService } from './health.service.js';

const healthService = new HealthService();

export function registerHealthRoutes(app: FastifyInstance): void {
  app.get('/api/health', async () => {
    return apiSuccess(healthService.getStatus());
  });
}
