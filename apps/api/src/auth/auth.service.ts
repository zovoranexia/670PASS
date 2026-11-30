import { HttpStatus, Injectable } from '@nestjs/common';
import {
  isPermission,
  type ChangePasswordInput,
  type LoginInput,
  type Permission,
  type UpdateProfileInput,
} from '@670pass/shared';
import { AuditService } from '../audit/audit.service.js';
import { CryptoContext, CryptoService } from '../common/crypto/crypto.service.js';
import { AppException } from '../common/errors/app-exception.js';
import type { RequestContext } from '../common/http/request-context.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { toUserDto, type AuthUser, type UserDto } from './auth.types.js';
import { LockoutService } from './lockout.service.js';
import { PasswordService } from './password.service.js';
import { SessionService, type IssuedRefreshToken } from './session.service.js';
import { TokenService } from './token.service.js';
import { TotpService } from './totp.service.js';

export interface AuthResult {
  accessToken: string;
  expiresIn: number;
  user: UserDto;
  refresh: IssuedRefreshToken;
}

const userWithAccess = {
  roles: {
    include: { role: { include: { permissions: { include: { permission: true } } } } },
  },
} as const;

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly sessions: SessionService,
    private readonly lockout: LockoutService,
    private readonly totp: TotpService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
  ) {}

  // ───────────────────────── sign in / out ─────────────────────────

  async login(input: LoginInput, ctx: RequestContext): Promise<AuthResult> {
    const identifier = input.username.trim().toLowerCase();
    await this.lockout.assertNotLocked(identifier, ctx.ip);

    const user = await this.prisma.user.findFirst({
      where: {
        OR: [
          { username: { equals: identifier, mode: 'insensitive' } },
          { email: { equals: identifier, mode: 'insensitive' } },
        ],
      },
    });

    let passwordOk = false;
    if (user) passwordOk = await this.passwords.verify(user.passwordHash, input.password);
    else await this.passwords.verifyDummy(input.password);

    if (!user || !user.isActive || !passwordOk) {
      throw await this.failLogin(
        identifier,
        ctx,
        user?.id ?? null,
        user && !user.isActive ? 'INACTIVE' : 'BAD_PASSWORD',
      );
    }

    if (user.mfaEnabled) {
      // Asking for the code is not a failed attempt; a wrong code is.
      if (!input.totpCode) throw AppException.unauthorized('MFA_REQUIRED', 'auth.mfaHint');
      const secret = this.crypto.decrypt(
        user.mfaSecretEncrypted ?? '',
        CryptoContext.userMfaSecret,
      );
      if (!(await this.totp.verify(user.id, secret, input.totpCode))) {
        throw await this.failLogin(
          identifier,
          ctx,
          user.id,
          'BAD_TOTP',
          'MFA_INVALID',
          'errors.mfaInvalid',
        );
      }
    }

    await this.lockout.reset(identifier);

    const upgradedHash = this.passwords.needsRehash(user.passwordHash)
      ? await this.passwords.hash(input.password)
      : null;

    const refresh = await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date(), ...(upgradedHash ? { passwordHash: upgradedHash } : {}) },
      });
      const issued = await this.sessions.create(user.id, ctx, tx);
      await this.audit.record(
        {
          action: 'AUTH_LOGIN',
          entityType: 'User',
          entityId: user.id,
          actor: { userId: user.id, username: user.username },
          ctx,
          after: { mfa: user.mfaEnabled },
        },
        tx,
      );
      return issued;
    });

    return this.buildResult(user.id, refresh);
  }

  private async failLogin(
    identifier: string,
    ctx: RequestContext,
    userId: string | null,
    reason: string,
    code = 'INVALID_CREDENTIALS',
    key = 'errors.invalidCredentials',
  ): Promise<AppException> {
    const locked = await this.lockout.recordFailure(identifier, ctx.ip);
    await this.audit.record({
      action: 'AUTH_LOGIN_FAILED',
      entityType: 'User',
      entityId: userId,
      actor: { userId, username: identifier.slice(0, 120) },
      ctx,
      after: { reason, locked: locked !== null },
    });
    return locked ?? AppException.unauthorized(code, key);
  }

  /** Rotates the refresh token and issues a new access token. */
  async refresh(rawRefreshToken: string, ctx: RequestContext): Promise<AuthResult> {
    const refresh = await this.sessions.rotate(rawRefreshToken, ctx);
    const user = await this.prisma.user.findUnique({
      where: { id: refresh.userId },
      select: { isActive: true },
    });
    if (!user?.isActive) {
      await this.sessions.revokeFamily(refresh.familyId);
      throw AppException.unauthorized('INVALID_TOKEN', 'errors.invalidToken');
    }
    return this.buildResult(refresh.userId, refresh);
  }

  /** Idempotent: unknown / expired tokens are ignored so the cookie can always be cleared. */
  async logout(rawRefreshToken: string | undefined, ctx: RequestContext): Promise<void> {
    if (!rawRefreshToken) return;
    const family = await this.sessions.findFamily(rawRefreshToken);
    if (!family) return;
    await this.sessions.revokeFamily(family.familyId);
    const user = await this.prisma.user.findUnique({
      where: { id: family.userId },
      select: { username: true },
    });
    await this.audit.record({
      action: 'AUTH_LOGOUT',
      entityType: 'User',
      entityId: family.userId,
      actor: { userId: family.userId, username: user?.username ?? null },
      ctx,
    });
  }

  private async buildResult(userId: string, refresh: IssuedRefreshToken): Promise<AuthResult> {
    const authUser = await this.loadAuthUser(userId, refresh.familyId);
    if (!authUser) throw AppException.unauthorized('INVALID_TOKEN', 'errors.invalidToken');
    return {
      accessToken: await this.tokens.signAccessToken(userId, refresh.familyId),
      expiresIn: this.tokens.accessTtlSeconds,
      user: toUserDto(authUser),
      refresh,
    };
  }

  // ───────────────────────── principal loading ─────────────────────────

  /** Loads the user with the union of all role permissions. Null when missing or deactivated. */
  async loadAuthUser(userId: string, familyId: string): Promise<AuthUser | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: userWithAccess,
    });
    if (!user || !user.isActive) return null;
    const permissions = new Set<Permission>();
    for (const userRole of user.roles) {
      for (const rp of userRole.role.permissions) {
        if (isPermission(rp.permission.code)) permissions.add(rp.permission.code);
      }
    }
    return {
      id: user.id,
      username: user.username,
      email: user.email,
      fullName: user.fullName,
      language: user.language,
      mfaEnabled: user.mfaEnabled,
      mustChangePassword: user.mustChangePassword,
      roles: user.roles.map((r) => r.role.name).sort(),
      permissions,
      familyId,
    };
  }

  /** Used by the JWT guard: valid signature + live session family + active user. */
  async authenticateAccessToken(token: string): Promise<AuthUser> {
    const claims = await this.tokens.verifyAccessToken(token);
    const [user, familyActive] = await Promise.all([
      this.loadAuthUser(claims.sub, claims.fid),
      this.sessions.isFamilyActive(claims.fid),
    ]);
    if (!user || !familyActive)
      throw AppException.unauthorized('SESSION_REVOKED', 'errors.invalidToken');
    return user;
  }

  // ───────────────────────── password ─────────────────────────

  async changePassword(
    user: AuthUser,
    input: ChangePasswordInput,
    ctx: RequestContext,
  ): Promise<void> {
    const row = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (!(await this.passwords.verify(row.passwordHash, input.currentPassword))) {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'INVALID_CREDENTIALS',
        'errors.invalidCredentials',
      );
    }
    const passwordHash = await this.passwords.hash(input.newPassword);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash, mustChangePassword: false, passwordChangedAt: new Date() },
      });
      // Sign out every other device; keep the one that just proved knowledge of the password.
      await this.sessions.revokeAllForUser(user.id, user.familyId, tx);
      await this.audit.record(
        {
          action: 'USER_UPDATED',
          entityType: 'User',
          entityId: user.id,
          actor: { userId: user.id, username: user.username },
          ctx,
          after: { event: 'PASSWORD_CHANGED' },
        },
        tx,
      );
    });
  }

  // ───────────────────────── profile ─────────────────────────

  async updateProfile(
    user: AuthUser,
    input: UpdateProfileInput,
    ctx: RequestContext,
  ): Promise<UserDto> {
    const before = { fullName: user.fullName, language: user.language };
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          ...(input.fullName ? { fullName: input.fullName } : {}),
          ...(input.language ? { language: input.language } : {}),
        },
      });
      await this.audit.record(
        {
          action: 'USER_UPDATED',
          entityType: 'User',
          entityId: user.id,
          actor: { userId: user.id, username: user.username },
          ctx,
          before,
          after: {
            fullName: input.fullName ?? user.fullName,
            language: input.language ?? user.language,
          },
        },
        tx,
      );
    });
    const updated = await this.loadAuthUser(user.id, user.familyId);
    return toUserDto(updated!);
  }

  // ───────────────────────── two-factor authentication ─────────────────────────

  /** Step 1: generates and stores (encrypted) a pending secret; MFA stays off until confirmed. */
  async setupMfa(user: AuthUser): Promise<{ secret: string; otpauthUri: string }> {
    if (user.mfaEnabled) throw AppException.conflict('MFA_ALREADY_ENABLED', 'auth.mfaEnabled');
    const secret = this.totp.generateSecret();
    await this.prisma.user.update({
      where: { id: user.id },
      data: { mfaSecretEncrypted: this.crypto.encrypt(secret, CryptoContext.userMfaSecret) },
    });
    return { secret, otpauthUri: this.totp.uri(secret, user.username) };
  }

  /** Step 2: the user proves the authenticator works by entering a code. */
  async enableMfa(user: AuthUser, code: string, ctx: RequestContext): Promise<void> {
    const row = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (row.mfaEnabled) throw AppException.conflict('MFA_ALREADY_ENABLED', 'auth.mfaEnabled');
    if (!row.mfaSecretEncrypted)
      throw AppException.unprocessable('MFA_NOT_SET_UP', 'errors.mfaInvalid');
    const secret = this.crypto.decrypt(row.mfaSecretEncrypted, CryptoContext.userMfaSecret);
    if (!(await this.totp.verify(user.id, secret, code))) {
      throw AppException.unauthorized('MFA_INVALID', 'errors.mfaInvalid');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { mfaEnabled: true } });
      await this.audit.record(
        {
          action: 'AUTH_MFA_ENABLED',
          entityType: 'User',
          entityId: user.id,
          actor: { userId: user.id, username: user.username },
          ctx,
        },
        tx,
      );
    });
  }

  /** Disabling requires BOTH the password and a current code. */
  async disableMfa(
    user: AuthUser,
    password: string,
    code: string,
    ctx: RequestContext,
  ): Promise<void> {
    const row = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (!row.mfaEnabled || !row.mfaSecretEncrypted) return;
    const secret = this.crypto.decrypt(row.mfaSecretEncrypted, CryptoContext.userMfaSecret);
    const passwordOk = await this.passwords.verify(row.passwordHash, password);
    const codeOk = passwordOk && (await this.totp.verify(user.id, secret, code));
    if (!passwordOk || !codeOk)
      throw AppException.unauthorized('INVALID_CREDENTIALS', 'errors.invalidCredentials');
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { mfaEnabled: false, mfaSecretEncrypted: null },
      });
      await this.audit.record(
        {
          action: 'USER_UPDATED',
          entityType: 'User',
          entityId: user.id,
          actor: { userId: user.id, username: user.username },
          ctx,
          after: { event: 'MFA_DISABLED' },
        },
        tx,
      );
    });
  }
}
