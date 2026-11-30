import { HttpException, HttpStatus } from '@nestjs/common';
import type { MessageParams } from '@670pass/i18n';

/**
 * Domain error carrying a stable machine `code` plus an i18n message key. The global filter
 * localises `messageKey` per request (user preference → cookie → Accept-Language).
 */
export class AppException extends HttpException {
  constructor(
    status: HttpStatus,
    public readonly code: string,
    public readonly messageKey: string,
    public readonly params?: MessageParams,
    public readonly details?: unknown,
  ) {
    super({ code, messageKey }, status);
  }

  static unauthorized(code = 'UNAUTHORIZED', key = 'errors.unauthorized', params?: MessageParams) {
    return new AppException(HttpStatus.UNAUTHORIZED, code, key, params);
  }
  static forbidden(code = 'FORBIDDEN', key = 'errors.forbidden', params?: MessageParams) {
    return new AppException(HttpStatus.FORBIDDEN, code, key, params);
  }
  static notFound(code: string, key: string, params?: MessageParams) {
    return new AppException(HttpStatus.NOT_FOUND, code, key, params);
  }
  static conflict(code: string, key: string, params?: MessageParams) {
    return new AppException(HttpStatus.CONFLICT, code, key, params);
  }
  static unprocessable(code: string, key: string, params?: MessageParams, details?: unknown) {
    return new AppException(HttpStatus.UNPROCESSABLE_ENTITY, code, key, params, details);
  }
}
