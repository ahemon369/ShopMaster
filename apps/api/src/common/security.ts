import type { INestApplication } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/**
 * Phase 15 HTTP hardening for the API process (also used by tests so the
 * security suite exercises the real middleware, not a copy):
 * - security headers on every response, X-Powered-By removed
 * - strict CSP for the JSON API (Swagger UI path exempted, it needs
 *   inline script/style; Swagger itself is disabled in production
 *   unless ENABLE_SWAGGER=true)
 * - explicit body-size limits (JSON 2MB covers a 50-sale offline sync
 *   batch; urlencoded 100KB covers gateway callbacks)
 * - trust proxy only when configured (TRUST_PROXY_HOPS), so req.ip used
 *   by rate limiting/audit cannot be spoofed via X-Forwarded-For when
 *   the API is directly exposed.
 */
export function applyHttpSecurity(
  app: INestApplication,
  options: { trustProxyHops?: number; production?: boolean } = {},
): void {
  const expressApp = app.getHttpAdapter().getInstance() as {
    disable: (setting: string) => void;
    set: (setting: string, value: unknown) => void;
  };
  expressApp.disable('x-powered-by');
  if ((options.trustProxyHops ?? 0) > 0) {
    expressApp.set('trust proxy', options.trustProxyHops);
  }

  const withBodyParser = app as INestApplication & {
    useBodyParser: (parser: string, options: Record<string, unknown>) => void;
  };
  withBodyParser.useBodyParser('json', { limit: '2mb' });
  withBodyParser.useBodyParser('urlencoded', { limit: '100kb', extended: true });

  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (!req.path.startsWith('/api/docs')) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      );
    }
    if (options.production) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });
}

/**
 * CSRF defense for the one cookie-authenticated endpoint family
 * (POST /auth/refresh). Bearer-token endpoints are CSRF-immune (custom
 * Authorization header). The refresh cookie is SameSite=Lax + httpOnly;
 * additionally, when a browser sends Origin/Referer it must match the
 * configured web origin allowlist. Non-browser clients without Origin
 * still work (they cannot be CSRF victims).
 */
export function assertAllowedOrigin(req: Request, webOrigin: string): boolean {
  const allowed = webOrigin.split(',').map((o) => o.trim());
  const origin = req.headers.origin;
  if (origin) return allowed.includes(origin);
  const referer = req.headers.referer;
  if (referer) {
    try {
      return allowed.includes(new URL(referer).origin);
    } catch {
      return false;
    }
  }
  return true;
}
