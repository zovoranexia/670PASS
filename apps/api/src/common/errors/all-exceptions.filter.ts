import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { pickLocale, translate, type Locale } from '@670pass/i18n';
import type { Request, Response } from 'express';
import { ZodError } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { AppException } from './app-exception.js';
import { zodErrorToDetails } from './zod-i18n.js';

export function localeForRequest(req: Request): Locale {
  const cookies = (req as { cookies?: Record<string, string> }).cookies;
  return pickLocale({
    userPreference: req.user?.language,
    cookie: cookies?.NEXT_LOCALE,
    acceptLanguage: req.headers['accept-language'],
  });
}

const HTTP_STATUS_KEYS: Partial<Record<number, { code: string; key: string }>> = {
  400: { code: 'BAD_REQUEST', key: 'errors.validationFailed' },
  401: { code: 'UNAUTHORIZED', key: 'errors.unauthorized' },
  403: { code: 'FORBIDDEN', key: 'errors.forbidden' },
  404: { code: 'NOT_FOUND', key: 'errors.notFound' },
  409: { code: 'CONFLICT', key: 'errors.conflict' },
  429: { code: 'TOO_MANY_REQUESTS', key: 'errors.tooManyRequests' },
};

/** Turns every thrown error into `{ statusCode, code, message, details? }` in the caller's language. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const locale = localeForRequest(req);

    let status: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let key = 'errors.internal';
    let params: Record<string, string | number | null | undefined> | undefined;
    let details: unknown;

    if (exception instanceof AppException) {
      status = exception.getStatus();
      code = exception.code;
      key = exception.messageKey;
      params = exception.params;
      details = exception.details;
    } else if (exception instanceof ZodError) {
      status = HttpStatus.BAD_REQUEST;
      code = 'VALIDATION_FAILED';
      key = 'errors.validationFailed';
      details = zodErrorToDetails(exception).map((d) => ({
        path: d.path,
        message: translate(locale, d.key),
      }));
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const mapped = HTTP_STATUS_KEYS[status];
      code = mapped?.code ?? 'HTTP_ERROR';
      key = mapped?.key ?? 'errors.internal';
    } else if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        status = HttpStatus.CONFLICT;
        code = 'CONFLICT';
        key = 'errors.conflict';
      } else if (exception.code === 'P2025') {
        status = HttpStatus.NOT_FOUND;
        code = 'NOT_FOUND';
        key = 'errors.notFound';
      }
    }

    if (status >= 500) {
      this.logger.error(
        exception instanceof Error ? (exception.stack ?? exception.message) : String(exception),
      );
    }

    res.status(status).json({
      statusCode: status,
      code,
      message: translate(locale, key, params),
      ...(details === undefined ? {} : { details }),
    });
  }
}
