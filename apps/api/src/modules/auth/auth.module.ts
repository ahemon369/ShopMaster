import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { LoginRateLimitGuard } from './login-rate-limit.guard';
import { MailService } from './mail.service';
import { RateLimitService } from './rate-limit.service';
import { JwtStrategy, LocalStrategy, requireAccessSecret } from './strategies';

@Module({
  imports: [
    PassportModule,
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: requireAccessSecret(),
        signOptions: { algorithm: 'HS256' as const },
        verifyOptions: { algorithms: ['HS256' as const] },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    LocalStrategy,
    JwtStrategy,
    MailService,
    RateLimitService,
    LoginRateLimitGuard,
  ],
  exports: [AuthService, MailService, RateLimitService],
})
export class AuthModule {}
