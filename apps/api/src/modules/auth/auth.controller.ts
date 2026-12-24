import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { loadEnv } from '@shopmaster/config';
import type { Request, Response } from 'express';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { CurrentUser } from '../../common/auth/decorators';
import { JwtAuthGuard, LocalAuthGuard } from '../../common/auth/guards';
import { LoginDto, RegisterDto } from './auth.dto';
import { AuthService, REFRESH_COOKIE, type AuthResult } from './auth.service';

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
  constructor(private readonly auth: AuthService) {}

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
    const result = await this.auth.register(dto, req.ip);
    return this.respond(result, res);
  }

  @Post('login')
  @HttpCode(200)
  @UseGuards(LocalAuthGuard)
  @ApiOperation({ summary: 'Login with email + password (Passport local)' })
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
    const result = await this.auth.refresh(readCookie(req, REFRESH_COOKIE), {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return this.respond(result, res);
  }

  @Post('logout')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke the refresh token and clear the cookie' })
  async logout(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.auth.logout(readCookie(req, REFRESH_COOKIE), user, req.ip);
    res.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth' });
    return { ok: true };
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Current user, tenant, role, permissions and branches' })
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.me(user);
  }

  private respond(result: AuthResult, res: Response) {
    const env = loadEnv();
    res.cookie(REFRESH_COOKIE, result.refreshToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
      path: '/api/v1/auth',
      maxAge: env.JWT_REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000,
    });
    const { refreshToken: _omit, ...body } = result;
    return body;
  }
}
