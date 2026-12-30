import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { RateLimitService } from '../modules/auth/rate-limit.service';

/**
 * Phase 15 global API throttling (Redis fixed window, fail-open like the
 * auth limiter — documented trade-off: a Redis outage must not take the
 * whole API down; auth endpoints keep their stricter limits).
 * Health checks are exempt (load-balancer probes). Expensive paths
 * (exports, imports, reports, POS snapshot, notification run-checks,
 * gateway callbacks) get a much lower ceiling.
 */
const EXPENSIVE =
  /\/(export|import|reports\/|pos\/snapshot|notifications\/run-checks|billing\/callbacks|public\/(catalog|rental-portal))/;

@Injectable()
export class GlobalThrottleGuard implements CanActivate {
  constructor(private readonly rateLimit: RateLimitService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    if (req.path.includes('/health')) return true;
    const bucket = EXPENSIVE.test(req.path) ? 'expensive' : 'global';
    await this.rateLimit.assertWindowLimit(bucket, req.ip);
    return true;
  }
}
