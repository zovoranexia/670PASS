import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hasAllPermissions, type Permission } from '@670pass/shared';
import type { Request } from 'express';
import { AppException } from '../common/errors/app-exception.js';
import { AuthService } from './auth.service.js';
import { ALLOW_PASSWORD_CHANGE_PENDING_KEY, IS_PUBLIC_KEY, PERMISSIONS_KEY } from './decorators.js';

function bearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const [scheme, token] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : null;
}

/** Global guard: every route requires a valid access token unless marked @Public(). */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // APP_GUARD also reaches WebSocket gateways; those authenticate in their handshake middleware
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const token = bearerToken(req);
    if (!token) throw AppException.unauthorized();

    const user = await this.auth.authenticateAccessToken(token);
    req.user = user;

    // A freshly seeded / reset account may only change its password until it does.
    if (
      user.mustChangePassword &&
      !this.reflector.getAllAndOverride<boolean>(ALLOW_PASSWORD_CHANGE_PENDING_KEY, targets)
    ) {
      throw AppException.forbidden('PASSWORD_CHANGE_REQUIRED', 'errors.passwordChangeRequired');
    }
    return true;
  }
}

/** Global guard (runs after JwtAuthGuard): enforces @RequirePermissions(...). */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;
    const required = this.reflector.getAllAndMerge<Permission[]>(PERMISSIONS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) return true;

    const user = context.switchToHttp().getRequest<Request>().user;
    if (!user) throw AppException.unauthorized();
    if (!hasAllPermissions(user.permissions, required)) throw AppException.forbidden();
    return true;
  }
}
