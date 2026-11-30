import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { INTEGRATION_HEADERS, INTEGRATION_MAX_SKEW_SECONDS } from '@670pass/shared';
import type { Request } from 'express';
import { hmacSha256Hex, safeEqualHex } from '../common/crypto/aes-gcm.js';
import { AppException } from '../common/errors/app-exception.js';
import { KV_STORE, type KeyValueStore } from '../common/kv/kv-store.js';
import { ApiKeysService, type ApiKeyPrincipal } from './api-keys.service.js';

export const API_SCOPE_KEY = 'requiredApiScope';
/** Scope the API key must have for this route (`persons:upsert`, `persons:status`). */
export const RequireApiScope = (scope: string) => SetMetadata(API_SCOPE_KEY, scope);

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      apiKey?: ApiKeyPrincipal;
    }
  }
}

/**
 * Inbound HRIS / CRM calls authenticate with an API key AND an HMAC-SHA256 signature:
 *
 *   X-API-Key:   p670_xxxxxxxx_...
 *   X-Timestamp: unix seconds (must be within ±300 s of the server clock)
 *   X-Signature: hex( HMAC-SHA256( signingSecret, `${timestamp}.${rawBody}` ) )
 *
 * Each signature is accepted once (replay protection) and keys carry scopes.
 */
@Injectable()
export class ApiKeyHmacGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly keys: ApiKeysService,
    @Inject(KV_STORE) private readonly kv: KeyValueStore,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { rawBody?: Buffer }>();
    const header = (name: string) => {
      const v = req.headers[name];
      return typeof v === 'string' ? v : undefined;
    };

    const key = await this.keys.authenticate(header(INTEGRATION_HEADERS.API_KEY));
    if (!key) throw AppException.unauthorized('API_KEY_INVALID', 'errors.apiKeyInvalid');

    const timestamp = header(INTEGRATION_HEADERS.TIMESTAMP);
    const signature = header(INTEGRATION_HEADERS.SIGNATURE);
    const seconds = timestamp && /^\d{9,12}$/.test(timestamp) ? Number(timestamp) : NaN;
    if (
      !Number.isFinite(seconds) ||
      Math.abs(Date.now() / 1000 - seconds) > INTEGRATION_MAX_SKEW_SECONDS
    ) {
      throw AppException.unauthorized('TIMESTAMP_SKEW', 'errors.timestampSkew');
    }

    if (!req.rawBody) throw AppException.unauthorized('HMAC_INVALID', 'errors.hmacInvalid');
    const expected = hmacSha256Hex(
      key.signingSecret,
      `${timestamp}.${req.rawBody.toString('utf8')}`,
    );
    if (
      !signature ||
      !/^[0-9a-f]{64}$/i.test(signature) ||
      !safeEqualHex(expected, signature.toLowerCase())
    ) {
      throw AppException.unauthorized('HMAC_INVALID', 'errors.hmacInvalid');
    }

    // A valid signature may be used once; the record outlives the accepted clock-skew window.
    if ((await this.kv.incr(`hmac:seen:${expected}`, INTEGRATION_MAX_SKEW_SECONDS * 2)) !== 1) {
      throw AppException.unauthorized('REPLAYED_REQUEST', 'errors.hmacInvalid');
    }

    const scope = this.reflector.getAllAndOverride<string | undefined>(API_SCOPE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (scope && !key.scopes.includes(scope))
      throw AppException.forbidden('API_SCOPE_DENIED', 'errors.forbidden');

    req.apiKey = key;
    return true;
  }
}
