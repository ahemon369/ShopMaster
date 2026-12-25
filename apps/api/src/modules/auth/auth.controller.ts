import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { loadEnv } from '@shopmaster/config';
import type { Request, Response } from 'express';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser } from '../../common/auth/decorators';
import { JwtAuthGuard, OptionalJwtAuthGuard, SuperAdminGuard } from '../../common/auth/guards';
import { assertAllowedOrigin } from '../../common/security';
import {
  AcceptInvitationDto,
  ForgotPasswordDto,
  LoginDto,
  RegisterDto,
  ResendVerificationDto,
  ResetPasswordDto,
  SwitchBusinessDto,
  VerifyEmailDto,
} from './auth.dto';
import { LoginRateLimitGuard } from './login-rate-limit.guard';
import { RateLimitService } from './rate-limit.service';
import { AuthService, REFRESH_COOKIE, type AuthResult } from './auth.service';

/**
 * Refresh cookie attributes. Web and API are cross-site in deployment
 * (e.g. *.vercel.app -> *.railway.app): SameSite=Lax cookies are not sent
 * on cross-site fetch POSTs, so /auth/refresh lost the session on every
 * full page load (proven on staging 2026-12-25). Production therefore
 * uses SameSite=None + Secure; CSRF is covered by the exact-origin check
 * on cookie-authenticated endpoints. Local dev stays Lax.
 */
export function refreshCookieOptions(env: ReturnType<typeof loadEnv>) {
  const production = env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    sameSite: production ? ('none' as const) : ('lax' as const),
    secure: production,
    path: '/api/v1/auth',
  };
}

function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return undefined;
}

@ApiTags('auth')
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly rateLimit: RateLimitService,
  ) {}

  @Post('register')
  @ApiOperation({
    summary: 'Create a shop (tenant) + owner account',
    description:
      'Provisions tenant, owner user, default branch and seeded roles/permissions ' +
      'in one transaction. Returns a 15-minute access JWT; the rotating refresh ' +
      'token is set as an httpOnly cookie.',
  })
  async register(
    @Body() dto: RegisterDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.rateLimit.assertIpLimit('register', req.ip);
    const result = await this.auth.register(dto, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return this.respond(result, res);
  }

  @Post('login')
  @HttpCode(200)
  @UseGuards(LoginRateLimitGuard)
  @ApiOperation({
    summary: 'Login with email + password (Passport local, rate limited)',
    description: 'Failed attempts are counted per IP+email in Redis (default 5/15min → 429).',
  })
  async login(
    @Body() _dto: LoginDto,
    @Req() req: Request & { user: { id: string; email: string; fullName: string } },
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.login(req.user, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return this.respond(result, res);
  }

  @Post('refresh')
  @HttpCode(200)
  @ApiCookieAuth(REFRESH_COOKIE)
  @ApiOperation({
    summary: 'Rotate the refresh token (httpOnly cookie) and get a new access JWT',
    description: 'Reuse of an already-rotated token revokes the whole token family.',
  })
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    // Phase 15 CSRF: cookie-authenticated endpoint — browser Origin (when
    // present) must be an allowed web origin. This exact-origin check is
    // what makes SameSite=None (cross-site web/API) safe here.
    if (!assertAllowedOrigin(req, loadEnv().WEB_ORIGIN)) {
      throw new ForbiddenException('Cross-origin refresh rejected');
    }
    const result = await this.auth.refresh(readCookie(req, REFRESH_COOKIE), {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return this.respond(result, res);
  }

  @Post('logout')
  @HttpCode(200)
  // OptionalJwt: an expired access token must not trap the 30-day refresh
  // cookie; the cookie itself + Origin check authorize revocation.
  @UseGuards(OptionalJwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke the refresh token and clear the cookie' })
  async logout(
    @CurrentUser() user: AuthenticatedUser | null,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!assertAllowedOrigin(req, loadEnv().WEB_ORIGIN)) {
      throw new ForbiddenException('Cross-origin logout rejected');
    }
    await this.auth.logout(readCookie(req, REFRESH_COOKIE), user ?? undefined, req.ip);
    res.clearCookie(REFRESH_COOKIE, refreshCookieOptions(loadEnv()));
    return { ok: true };
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Current user, tenant, role, permissions and branches' })
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.me(user);
  }

  @Post('verify-email')
  @HttpCode(200)
  @ApiOperation({ summary: 'Verify email with the token from the verification link' })
  async verifyEmail(@Body() dto: VerifyEmailDto, @Req() req: Request) {
    await this.rateLimit.assertIpLimit('verify-email', req.ip);
    return this.auth.verifyEmail(dto.token, req.ip);
  }

  @Post('resend-verification')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Resend verification email (generic response, no enumeration)',
  })
  async resendVerification(@Body() dto: ResendVerificationDto, @Req() req: Request) {
    await this.rateLimit.assertIpLimit('resend-verification', req.ip);
    return this.auth.resendVerification(dto.email, req.ip);
  }

  @Post('forgot-password')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Request a password reset link (generic response, no enumeration)',
  })
  async forgotPassword(@Body() dto: ForgotPasswordDto, @Req() req: Request) {
    await this.rateLimit.assertIpLimit('forgot-password', req.ip);
    return this.auth.forgotPassword(dto.email, req.ip);
  }

  @Post('reset-password')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Reset password with the emailed token; revokes all sessions',
  })
  async resetPassword(@Body() dto: ResetPasswordDto, @Req() req: Request) {
    await this.rateLimit.assertIpLimit('reset-password', req.ip);
    return this.auth.resetPassword(dto.token, dto.newPassword, req.ip);
  }

  @Get('sessions')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List my active sessions (refresh-token families / devices)' })
  listSessions(@CurrentUser() user: AuthenticatedUser, @Req() req: Request) {
    return this.auth.listSessions(user, readCookie(req, REFRESH_COOKIE));
  }

  @Delete('sessions/:familyId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke one of my sessions by family id' })
  revokeSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('familyId') familyId: string,
    @Req() req: Request,
  ) {
    return this.auth.revokeSession(user, familyId, req.ip);
  }

  @Post('sessions/revoke-others')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke all my sessions except the current one' })
  revokeOtherSessions(@CurrentUser() user: AuthenticatedUser, @Req() req: Request) {
    return this.auth.revokeOtherSessions(user, readCookie(req, REFRESH_COOKIE), req.ip);
  }

  @Post('switch-business')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Switch the active business (membership verified server-side)',
    description:
      'The requested tenantId is never trusted: a new access JWT for that ' +
      'business is issued only if the caller has an ACTIVE membership there; ' +
      'otherwise 403. Refresh cookie stays user-level and is re-pointed so ' +
      'refresh-on-load restores the switched business.',
  })
  switchBusiness(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SwitchBusinessDto,
    @Req() req: Request,
  ) {
    return this.auth.switchBusiness(user, dto.tenantId, readCookie(req, REFRESH_COOKIE), req.ip);
  }

  @Post('accept-invitation')
  @HttpCode(200)
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({
    summary: 'Accept an employee invitation (new account or existing user)',
    description:
      'New email: send name+password to create the account. Existing email: ' +
      'be signed in as that user or send its current password. Returns a ' +
      'session scoped to the invited business.',
  })
  async acceptInvitation(
    @Body() dto: AcceptInvitationDto,
    @Req() req: Request & { user: AuthenticatedUser | null },
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.rateLimit.assertIpLimit('accept-invitation', req.ip);
    const result = await this.auth.acceptInvitation(dto, req.user ?? null, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return this.respond(result, res);
  }

  @Get('super-admin-check')
  @UseGuards(JwtAuthGuard, SuperAdminGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Super Admin only (platform flag; tenant roles never pass)',
  })
  superAdminCheck() {
    return { ok: true, isSuperAdmin: true };
  }

  private respond(result: AuthResult, res: Response) {
    const env = loadEnv();
    res.cookie(REFRESH_COOKIE, result.refreshToken, {
      ...refreshCookieOptions(env),
      maxAge: env.JWT_REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000,
    });
    const { refreshToken: _omit, ...body } = result;
    return body;
  }
}
