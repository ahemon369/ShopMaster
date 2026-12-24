import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

/**
 * Consistent API error envelope for every failure:
 *   { error: { code, message, details?, path, timestamp } }
 * Internal errors are logged with stack traces but never leaked to clients.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<Request>();
    const response = ctx.getResponse<Response>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let message = 'Internal server error';
    let details: unknown;

    // Phase 15: body-parser errors (payload too large / malformed JSON)
    // are client errors, not 500s.
    const rawStatus =
      exception && typeof exception === 'object'
        ? ((exception as { status?: number; statusCode?: number }).status ??
          (exception as { statusCode?: number }).statusCode)
        : undefined;
    const rawType =
      exception && typeof exception === 'object'
        ? (exception as { type?: string }).type
        : undefined;
    // Review fix: database connectivity failures (DB restart/failover,
    // pool timeout) are transient infrastructure errors — 503 so clients
    // (incl. offline POS sync) retry instead of treating them as bugs.
    const prismaCode =
      exception && typeof exception === 'object'
        ? (exception as { code?: string }).code
        : undefined;
    const errMessage = exception instanceof Error ? exception.message : '';
    const dbUnavailable =
      (typeof prismaCode === 'string' &&
        ['P1000', 'P1001', 'P1002', 'P1008', 'P1017', 'P2024'].includes(prismaCode)) ||
      errMessage.includes('Server has closed the connection') ||
      errMessage.includes("Can't reach database server");
    if (dbUnavailable) {
      status = HttpStatus.SERVICE_UNAVAILABLE;
      code = 'DATABASE_UNAVAILABLE';
      message = 'Database temporarily unavailable, please retry';
      this.logger.warn(
        `Database unavailable on ${request.method} ${request.url}: ${prismaCode ?? errMessage.slice(0, 120)}`,
      );
    } else if (rawStatus === 413 || rawType === 'entity.too.large') {
      status = HttpStatus.PAYLOAD_TOO_LARGE;
      code = 'PAYLOAD_TOO_LARGE';
      message = 'Request payload too large';
    } else if (rawType === 'entity.parse.failed' || exception instanceof SyntaxError) {
      status = HttpStatus.BAD_REQUEST;
      code = 'MALFORMED_JSON';
      message = 'Malformed JSON body';
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        message = body;
      } else if (body && typeof body === 'object') {
        const record = body as Record<string, unknown>;
        const rawMessage = record.message;
        if (Array.isArray(rawMessage)) {
          // class-validator failures arrive as an array of messages.
          message = 'Validation failed';
          details = rawMessage;
          code = 'VALIDATION_ERROR';
        } else if (typeof rawMessage === 'string') {
          message = rawMessage;
        }
        if (typeof record.error === 'string' && code === 'INTERNAL_ERROR') {
          code = record.error.toUpperCase().replace(/\s+/g, '_');
        }
        // Phase 14: additive structured details a service attached to an
        // HttpException (e.g. INSUFFICIENT_STOCK conflict fields). The
        // envelope shape is unchanged; details simply appears when set.
        if (details === undefined && record.details !== undefined) {
          details = record.details;
        }
      }
      if (code === 'INTERNAL_ERROR') code = HttpStatus[status] ?? 'HTTP_ERROR';
    } else {
      this.logger.error(
        `Unhandled exception on ${request.method} ${request.url}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    response.status(status).json({
      error: {
        code,
        message,
        ...(details !== undefined ? { details } : {}),
        path: request.url,
        timestamp: new Date().toISOString(),
      },
    });
  }
}
