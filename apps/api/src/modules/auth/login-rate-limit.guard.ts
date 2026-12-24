import { ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import { RateLimitService } from './rate-limit.service';

/**
 * Passport local login + Redis rate limiting:
 * - before auth: 429 if this IP+email already hit the failure cap;
 * - on bad credentials: record the failure, then 401 as usual;
 * - on success: clear the failure counter.
 */
@Injectable()
export class LoginRateLimitGuard extends AuthGuard('local') {
  constructor(private readonly rateLimit: RateLimitService) {
    super();
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const email = typeof req.body?.email === 'string' ? req.body.email : '';
    await this.rateLimit.assertLoginAllowed(req.ip, email);
    try {
      const ok = (await super.canActivate(context)) as boolean;
      await this.rateLimit.clearLoginFailures(req.ip, email);
      return ok;
    } catch (err) {
      if (err instanceof UnauthorizedException) {
        await this.rateLimit.recordLoginFailure(req.ip, email);
      }
      throw err;
    }
  }
}
