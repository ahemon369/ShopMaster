import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { HealthService, type ReadinessStatus } from './health.service';

export interface HealthStatus {
  status: 'ok';
  service: 'shopmaster-api';
  version: string;
  timestamp: string;
}

@ApiTags('health')
@Controller({ path: 'health', version: '1' })
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  /** Liveness: process is up. Used by Railway healthcheck. */
  @Get()
  @ApiOperation({ summary: 'Liveness probe' })
  check(): HealthStatus {
    return {
      status: 'ok',
      service: 'shopmaster-api',
      version: process.env.npm_package_version ?? '0.1.0',
      timestamp: new Date().toISOString(),
    };
  }

  /** Readiness: real DB/Redis connectivity (degraded, never throws). */
  @Get('ready')
  @ApiOperation({ summary: 'Readiness probe (database + redis)' })
  ready(): Promise<ReadinessStatus> {
    return this.healthService.readiness();
  }
}
