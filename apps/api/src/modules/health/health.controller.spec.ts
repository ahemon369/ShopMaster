import { HealthController } from './health.controller';
import type { HealthService } from './health.service';

describe('HealthController', () => {
  const stubService = {
    readiness: jest.fn().mockResolvedValue({
      status: 'ok',
      database: 'not_configured',
      redis: 'not_configured',
      timestamp: new Date().toISOString(),
    }),
  } as unknown as HealthService;

  it('reports ok liveness status', () => {
    const result = new HealthController(stubService).check();
    expect(result.status).toBe('ok');
    expect(result.service).toBe('shopmaster-api');
    expect(Number.isNaN(Date.parse(result.timestamp))).toBe(false);
  });

  it('delegates readiness to the service', async () => {
    const result = await new HealthController(stubService).ready();
    expect(result.status).toBe('ok');
    expect(result.database).toBe('not_configured');
  });
});
