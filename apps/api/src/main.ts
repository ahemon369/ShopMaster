import 'reflect-metadata';
import { Logger, ValidationPipe, VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { loadEnv } from '@shopmaster/config';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';
import { applyHttpSecurity } from './common/security';

async function bootstrap(): Promise<void> {
  const env = loadEnv();
  const app = await NestFactory.create(AppModule);

  // API versioning: /api/v1/... (URI versioning, default version 1).
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });

  // Phase 15: headers, body limits, trust-proxy (see common/security.ts).
  applyHttpSecurity(app, {
    trustProxyHops: env.TRUST_PROXY_HOPS,
    production: env.NODE_ENV === 'production',
  });

  app.enableCors({
    origin: env.WEB_ORIGIN.split(',').map((o) => o.trim()),
    credentials: true,
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalInterceptors(new LoggingInterceptor());
  app.enableShutdownHooks();

  // Swagger / OpenAPI documentation at /api/docs (JSON at /api/docs-json).
  const swaggerConfig = new DocumentBuilder()
    .setTitle('ShopMaster API')
    .setDescription(
      'Multi-tenant SaaS API for managing shops in Bangladesh. ' +
        'Tenant context comes from the JWT; money is integer poisha.',
    )
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  // Phase 15: do not publish the full API map in production by default.
  if (env.NODE_ENV !== 'production' || process.env.ENABLE_SWAGGER === 'true') {
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document);
  }

  await app.listen(env.PORT);
  Logger.log(`ShopMaster API listening on http://localhost:${env.PORT}/api/v1`, 'Bootstrap');
  Logger.log(`Swagger docs at http://localhost:${env.PORT}/api/docs`, 'Bootstrap');
}

void bootstrap();
