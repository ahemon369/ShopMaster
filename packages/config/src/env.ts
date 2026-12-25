import { z } from 'zod';

/**
 * Environment validation. The process refuses to boot on invalid config.
 * DATABASE_URL/REDIS_URL are optional in Phase 0 (health endpoint only);
 * they become required when the modules that use them land (Phase 1+).
 */
const envSchema = z
  .object({
    // Phase 15 audit: default to production so a deploy that forgets
    // NODE_ENV fails closed (no dev tokens, Secure cookie, secret checks)
    // instead of leaking password-reset tokens.
    NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
    // Phase 16: deployment environment, distinct from NODE_ENV. The cloud
    // staging deployment runs NODE_ENV=production (hardening on) with
    // APP_ENV=staging so gateway SANDBOX credentials can be tested there,
    // while real production (APP_ENV=production, the fail-closed default)
    // refuses sandbox credentials and staging refuses LIVE credentials.
    APP_ENV: z.enum(['staging', 'production']).default('production'),
    // Dev-only response tokens (reset/verify/invite) require this explicit
    // opt-in on top of non-production NODE_ENV; refused in production.
    ALLOW_DEV_TOKENS: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    PORT: z.coerce.number().int().positive().default(4000),
    // Comma-separated list of allowed web origins (CORS, credentials enabled).
    WEB_ORIGIN: z.string().min(1).default('http://localhost:3000'),
    DATABASE_URL: z.string().url().optional(),
    DIRECT_URL: z.string().url().optional(),
    REDIS_URL: z.string().url().optional(),
    JWT_ACCESS_SECRET: z.string().min(16).optional(),
    JWT_REFRESH_SECRET: z.string().min(16).optional(),
    JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().max(3600).default(900),
    JWT_REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(30),
    // Phase 4 auth. When true, unverified users cannot log in (403).
    EMAIL_VERIFICATION_REQUIRED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    // Platform (Super Admin) bootstrap: comma-separated owner emails that are
    // promoted to isPlatformAdmin on token issue. Promotion only — removing
    // an email here does not demote (demote in DB/admin to avoid lockout by
    // a missing env var). Set only to the platform owner's own email(s).
    PLATFORM_ADMIN_EMAILS: z.string().default(''),
    // SMTP (optional): without SMTP_HOST, mail is recorded as a Notification
    // row + structured log; dev responses carry the link (never in production).
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    SMTP_FROM: z.string().default('ShopMaster <no-reply@shopmaster.example>'),
    // HTTPS email API (Resend). Preferred where outbound SMTP ports are
    // blocked (Railway trial/Hobby blocks 25/465/587 — proven 2026-12-25
    // staging: smtp.gmail.com:587 connection timeout). When set, mail
    // goes via https://api.resend.com instead of SMTP. MAIL_FROM
    // overrides SMTP_FROM as the sender (e.g. onboarding@resend.dev
    // until a custom domain is verified in Resend).
    RESEND_API_KEY: z.string().optional(),
    MAIL_FROM: z.string().optional(),
    // Auth rate limiting (Redis fixed window, fail-open — see RateLimitService).
    AUTH_LOGIN_MAX_FAILURES: z.coerce.number().int().positive().default(5),
    AUTH_LOGIN_WINDOW_SECONDS: z.coerce.number().int().positive().default(900),
    AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
    AUTH_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().positive().default(900),
    R2_ACCOUNT_ID: z.string().optional(),
    S3_ENDPOINT: z.string().url().optional().or(z.literal('')),
    S3_REGION: z.string().default('auto'),
    S3_BUCKET: z.string().optional(),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    S3_PUBLIC_BASE_URL: z.string().url().optional().or(z.literal('')),
    // Phase 12 payment gateways. All optional: without merchant credentials
    // checkout returns 503 GATEWAY_NOT_CONFIGURED and never activates a plan.
    PUBLIC_API_URL: z.string().url().default('http://localhost:4000'),
    PUBLIC_WEB_URL: z.string().url().default('http://localhost:3000'),
    SSLCOMMERZ_STORE_ID: z.string().optional(),
    SSLCOMMERZ_STORE_PASSWORD: z.string().optional(),
    SSLCOMMERZ_IS_SANDBOX: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    BKASH_APP_KEY: z.string().optional(),
    BKASH_APP_SECRET: z.string().optional(),
    BKASH_USERNAME: z.string().optional(),
    BKASH_PASSWORD: z.string().optional(),
    BKASH_IS_SANDBOX: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    NAGAD_MERCHANT_ID: z.string().optional(),
    NAGAD_PUBLIC_KEY: z.string().optional(),
    NAGAD_PRIVATE_KEY: z.string().optional(),
    NAGAD_IS_SANDBOX: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    // Phase 15: number of trusted reverse-proxy hops for req.ip (rate
    // limiting / audit). 0 = direct. Set 1 behind Railway/Render/Vercel
    // proxy; never trust X-Forwarded-For from the open internet directly.
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  })
  .superRefine((env, ctx) => {
    // Phase 15 production hardening: refuse to boot a production process
    // with missing/weak secrets or missing datastores instead of failing
    // open at request time.
    if (env.NODE_ENV !== 'production') return;
    const require = (ok: boolean, path: string, message: string) => {
      if (!ok) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    };
    require(!!env.DATABASE_URL, 'DATABASE_URL', 'required in production');
    require(!!env.REDIS_URL, 'REDIS_URL', 'required in production');
    require((env.JWT_ACCESS_SECRET?.length ?? 0) >=
      32, 'JWT_ACCESS_SECRET', 'must be at least 32 characters in production');
    require((env.JWT_REFRESH_SECRET?.length ?? 0) >=
      32, 'JWT_REFRESH_SECRET', 'must be at least 32 characters in production');
    require(!/change|example|placeholder|dev-secret/i.test(
      `${env.JWT_ACCESS_SECRET ?? ''} ${env.JWT_REFRESH_SECRET ?? ''}`,
    ), 'JWT_ACCESS_SECRET', 'placeholder secrets from .env.example must be replaced in production');
    require(!!env.JWT_ACCESS_SECRET &&
      env.JWT_ACCESS_SECRET !==
        env.JWT_REFRESH_SECRET, 'JWT_REFRESH_SECRET', 'must differ from JWT_ACCESS_SECRET');
    const origins = env.WEB_ORIGIN.split(',').map((o) => o.trim());
    require(origins.every((o) =>
      o.startsWith('https://'),
    ), 'WEB_ORIGIN', 'production origins must be https:// (no wildcard/localhost)');
    require(!env.ALLOW_DEV_TOKENS, 'ALLOW_DEV_TOKENS', 'must not be enabled in production');
    // Phase 15 audit + Phase 16 APP_ENV matrix: sandbox credentials +
    // APP_ENV=production would let fake sandbox money activate real plans;
    // LIVE credentials + APP_ENV=staging would move real money on staging.
    // Refuse both mismatches; matched pairs (prod+live, staging+sandbox)
    // boot. No credentials at all always boots (checkout returns 503).
    const gateways = [
      ['SSLCOMMERZ_IS_SANDBOX', 'SSLCommerz', env.SSLCOMMERZ_STORE_ID, env.SSLCOMMERZ_IS_SANDBOX],
      ['BKASH_IS_SANDBOX', 'bKash', env.BKASH_APP_KEY, env.BKASH_IS_SANDBOX],
      ['NAGAD_IS_SANDBOX', 'Nagad', env.NAGAD_MERCHANT_ID, env.NAGAD_IS_SANDBOX],
    ] as const;
    for (const [path, name, credential, isSandbox] of gateways) {
      require(
        !(credential && isSandbox && env.APP_ENV === 'production'),
        path,
        `sandbox ${name} credentials are refused when APP_ENV=production (use APP_ENV=staging for sandbox testing)`,
      );
      require(
        !(credential && !isSandbox && env.APP_ENV === 'staging'),
        path,
        `live ${name} credentials are refused when APP_ENV=staging (real money must never move on staging)`,
      );
    }
  });

export type Env = z.infer<typeof envSchema>;

/** Dev response tokens only with explicit opt-in outside production. */
export function devTokensAllowed(env: Env): boolean {
  return env.NODE_ENV !== 'production' && env.ALLOW_DEV_TOKENS;
}

let cached: Env | undefined;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  if (source === process.env && cached) return cached;
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  if (source === process.env) cached = parsed.data;
  return parsed.data;
}
