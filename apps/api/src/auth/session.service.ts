import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sha256Hex, randomToken } from '../common/crypto/aes-gcm.js';
import { AppException } from '../common/errors/app-exception.js';
import type { RequestContext } from '../common/http/request-context.js';
import { APP_CONFIG, type AppConfig } from '../config/env.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** A rotated token presented again within this window is a benign race (two tabs), not theft. */
export const REUSE_GRACE_MS = 10_000;

export interface IssuedRefreshToken {
  rawToken: string;
  sessionId: string;
  familyId: string;
  userId: string;
  expiresAt: Date;
}

/**
 * Opaque refresh tokens with rotation and reuse detection. Only SHA-256 hashes are stored.
 * Every refresh retires the presented token and issues a new one in the same family; presenting a
 * retired token after the grace window revokes the entire family (assume it was stolen).
 */
@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private expiry(now = new Date()): Date {
    return new Date(now.getTime() + this.config.refreshTtlDays * 86_400_000);
  }

  /** Starts a new family (a fresh login). Pass `tx` to keep it atomic with other writes. */
  async create(
    userId: string,
    ctx: RequestContext,
    tx?: Prisma.TransactionClient,
    familyId: string = randomUUID(),
  ): Promise<IssuedRefreshToken> {
    const db = tx ?? this.prisma;
    const rawToken = randomToken(32);
    const expiresAt = this.expiry();
    const session = await db.refreshSession.create({
      data: {
        userId,
        familyId,
        tokenHash: sha256Hex(rawToken),
        userAgent: ctx.userAgent,
        ip: ctx.ip,
        expiresAt,
      },
    });
    return { rawToken, sessionId: session.id, familyId, userId, expiresAt };
  }

  /** Exchanges a valid refresh token for a new one (same family). */
  async rotate(rawToken: string, ctx: RequestContext): Promise<IssuedRefreshToken> {
    const now = new Date();
    const session = await this.prisma.refreshSession.findUnique({
      where: { tokenHash: sha256Hex(rawToken) },
    });
    if (!session) throw AppException.unauthorized('INVALID_TOKEN', 'errors.invalidToken');

    if (session.revokedAt) {
      const withinGrace =
        session.replacedById && now.getTime() - session.revokedAt.getTime() <= REUSE_GRACE_MS;
      if (!withinGrace && session.replacedById) await this.revokeFamily(session.familyId);
      throw AppException.unauthorized('TOKEN_REUSED', 'errors.invalidToken');
    }
    if (session.expiresAt <= now)
      throw AppException.unauthorized('TOKEN_EXPIRED', 'errors.tokenExpired');

    return this.prisma.$transaction(async (tx) => {
      // Compare-and-swap: only one concurrent caller can retire this token.
      const retired = await tx.refreshSession.updateMany({
        where: { id: session.id, revokedAt: null },
        data: { revokedAt: now, lastUsedAt: now },
      });
      if (retired.count !== 1)
        throw AppException.unauthorized('TOKEN_REUSED', 'errors.invalidToken');
      const next = await this.create(session.userId, ctx, tx, session.familyId);
      await tx.refreshSession.update({
        where: { id: session.id },
        data: { replacedById: next.sessionId },
      });
      return next;
    });
  }

  /** Finds the family of a presented token even if it was already rotated (for logout). */
  async findFamily(rawToken: string): Promise<{ familyId: string; userId: string } | null> {
    const session = await this.prisma.refreshSession.findUnique({
      where: { tokenHash: sha256Hex(rawToken) },
      select: { familyId: true, userId: true },
    });
    return session;
  }

  async revokeFamily(familyId: string): Promise<void> {
    await this.prisma.refreshSession.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Revokes every family of the user except `keepFamilyId` (password change, admin reset). */
  async revokeAllForUser(
    userId: string,
    keepFamilyId?: string,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    await (tx ?? this.prisma).refreshSession.updateMany({
      where: {
        userId,
        revokedAt: null,
        ...(keepFamilyId ? { familyId: { not: keepFamilyId } } : {}),
      },
      data: { revokedAt: new Date() },
    });
  }

  async isFamilyActive(familyId: string): Promise<boolean> {
    const live = await this.prisma.refreshSession.count({
      where: { familyId, revokedAt: null, expiresAt: { gt: new Date() } },
    });
    return live > 0;
  }
}
