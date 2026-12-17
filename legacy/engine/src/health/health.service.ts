export type SystemStatus = 'HEALTHY' | 'DEGRADED' | 'OFFLINE';

export interface HealthStatus {
  status: SystemStatus;
}

export class HealthService {
  getStatus(): HealthStatus {
    return { status: 'HEALTHY' };
  }
}
