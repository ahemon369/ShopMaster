import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { Observable, tap } from 'rxjs';

/**
 * Structured request logging with a correlation id (echoed as
 * `x-request-id`). Logs method, path, status and duration only — never
 * bodies, headers, tokens or other sensitive data.
 */
@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const requestId = (request.headers['x-request-id'] as string) || randomUUID();
    response.setHeader('x-request-id', requestId);
    const startedAt = Date.now();

    return next.handle().pipe(
      tap({
        next: () => {
          this.logger.log(
            `${request.method} ${request.url} ${response.statusCode} ${Date.now() - startedAt}ms [${requestId}]`,
          );
        },
        error: (err: Error) => {
          this.logger.warn(
            `${request.method} ${request.url} failed in ${Date.now() - startedAt}ms [${requestId}]: ${err.message}`,
          );
        },
      }),
    );
  }
}
