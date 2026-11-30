import { Injectable } from '@nestjs/common';
import {
  hasAllPermissions,
  isPermission,
  languageSchema,
  paginationQuerySchema,
  passwordSchema,
  requiredText,
  usernameSchema,
  type Language,
  type Paginated,
  type Permission,
} from '@670pass/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { LockoutService } from '../auth/lockout.service.js';
import { PasswordService } from '../auth/password.service.js';
import { SessionService } from '../auth/session.service.js';
import { AppException } from '../common/errors/app-exception.js';
import type { RequestContext } from '../common/http/request-context.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { generatePassword } from '../seed/seed.js';

/** Admin-created accounts always start with a temporary password that must be changed at first sign-in. */
export const adminUserCreateSchema = z.object({
  username: usernameSchema,
  email: z.email({ message: 'validation.invalidEmail' }),
  fullName: requiredText(120),
  /** Omit to have the system generate one (returned once) */
  password: passwordSchema.optional(),
  language: languageSchema.optional(),
  roleIds: z.array(z.uuid()).min(1, { message: 'validation.required' }),
});
export type AdminUserCreateInput = z.infer<typeof adminUserCreateSchema>;

/** PATCH body — explicit and default-free, so an omitted field is never reset. */
export const userPatchSchema = z.object({
  email: z.email({ message: 'validation.invalidEmail' }).optional(),
  fullName: requiredText(120).optional(),
  language: languageSchema.optional(),
  isActive: z.boolean().optional(),
  roleIds: z.array(z.uuid()).min(1, { message: 'validation.required' }).optional(),
});
export type UserPatchInput = z.infer<typeof userPatchSchema>;

export const userListQuerySchema = paginationQuerySchema.extend({
  roleId: z.uuid().optional(),
  active: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
export type UserListQuery = z.infer<typeof userListQuerySchema>;

const include = {
  roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } },
} satisfies Prisma.UserInclude;
type UserRow = Prisma.UserGetPayload<{ include: typeof include }>;

export interface UserAdminDto {
  id: string;
  username: string;
  email: string;
  fullName: string;
  language: Language;
  isActive: boolean;
  mfaEnabled: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  roles: Array<{ id: string; name: string; displayName: string }>;
}

const toDto = (u: UserRow): UserAdminDto => ({
  id: u.id,
  username: u.username,
  email: u.email,
  fullName: u.fullName,
  language: u.language,
  isActive: u.isActive,
  mfaEnabled: u.mfaEnabled,
  mustChangePassword: u.mustChangePassword,
  lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
  createdAt: u.createdAt.toISOString(),
  roles: u.roles
    .map((r) => ({ id: r.role.id, name: r.role.name, displayName: r.role.displayName }))
    .sort((a, b) => a.name.localeCompare(b.name)),
});

export interface UserActor {
  id: string;
  username: string;
  permissions: ReadonlySet<Permission>;
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly lockout: LockoutService,
  ) {}

  private async getRow(
    id: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<UserRow> {
    const row = await db.user.findUnique({ where: { id }, include });
    if (!row) throw AppException.notFound('USER_NOT_FOUND', 'errors.userNotFound');
    return row;
  }

  async list(query: UserListQuery): Promise<Paginated<UserAdminDto>> {
    const where: Prisma.UserWhereInput = {
      ...(query.active === undefined ? {} : { isActive: query.active }),
      ...(query.roleId ? { roles: { some: { roleId: query.roleId } } } : {}),
      ...(query.search
        ? {
            OR: [
              { username: { contains: query.search, mode: 'insensitive' } },
              { fullName: { contains: query.search, mode: 'insensitive' } },
              { email: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        include,
        orderBy: { fullName: query.sortDir === 'desc' ? 'desc' : 'asc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.user.count({ where }),
    ]);
    return { items: rows.map(toDto), total, page: query.page, pageSize: query.pageSize };
  }

  async get(id: string): Promise<UserAdminDto> {
    return toDto(await this.getRow(id));
  }

  /** Assigning a role grants its permissions, so the actor must already hold all of them. */
  private async assertCanAssign(actor: UserActor, roleIds: string[]) {
    const roles = await this.prisma.role.findMany({
      where: { id: { in: roleIds } },
      include: { permissions: { include: { permission: true } } },
    });
    if (roles.length !== new Set(roleIds).size)
      throw AppException.unprocessable('ROLE_NOT_FOUND', 'errors.roleNotFound');
    const granted = roles
      .flatMap((r) => r.permissions.map((p) => p.permission.code))
      .filter(isPermission);
    if (!hasAllPermissions(actor.permissions, granted))
      throw AppException.forbidden('ROLE_ESCALATION', 'errors.roleEscalation');
  }

  /** At least one active Super Administrator must always remain. */
  private async assertNotLastSuperAdmin(
    userId: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const others = await db.user.count({
      where: {
        id: { not: userId },
        isActive: true,
        roles: { some: { role: { name: 'SUPER_ADMIN' } } },
      },
    });
    if (others === 0) throw AppException.conflict('LAST_SUPER_ADMIN', 'errors.lastSuperAdmin');
  }

  private mapUnique(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const target = JSON.stringify(error.meta ?? {});
      throw target.includes('email')
        ? AppException.conflict('DUPLICATE_EMAIL', 'errors.duplicateEmail')
        : AppException.conflict('DUPLICATE_USERNAME', 'errors.duplicateUsername');
    }
    throw error;
  }

  async create(
    input: AdminUserCreateInput,
    actor: UserActor,
    ctx: RequestContext,
  ): Promise<{ user: UserAdminDto; temporaryPassword?: string }> {
    await this.assertCanAssign(actor, input.roleIds);
    const generated = input.password ? undefined : generatePassword();
    const passwordHash = await this.passwords.hash(input.password ?? generated!);
    try {
      const id = await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            username: input.username,
            email: input.email.toLowerCase(),
            fullName: input.fullName,
            passwordHash,
            language: input.language ?? 'en',
            mustChangePassword: true,
            roles: { create: [...new Set(input.roleIds)].map((roleId) => ({ roleId })) },
          },
        });
        await this.audit.record(
          {
            action: 'USER_CREATED',
            entityType: 'User',
            entityId: user.id,
            actor: { userId: actor.id, username: actor.username },
            ctx,
            after: { username: user.username, email: user.email, roleIds: input.roleIds },
          },
          tx,
        );
        return user.id;
      });
      return { user: await this.get(id), ...(generated ? { temporaryPassword: generated } : {}) };
    } catch (error) {
      this.mapUnique(error);
    }
  }

  async update(
    id: string,
    patch: UserPatchInput,
    actor: UserActor,
    ctx: RequestContext,
  ): Promise<UserAdminDto> {
    const before = await this.getRow(id);
    const wasSuperAdmin = before.roles.some((r) => r.role.name === 'SUPER_ADMIN');

    if (patch.isActive === false && id === actor.id) {
      throw AppException.conflict('CANNOT_DEACTIVATE_SELF', 'errors.cannotDeactivateSelf');
    }
    if (patch.roleIds) await this.assertCanAssign(actor, patch.roleIds);

    let losesSuperAdmin = false;
    if (patch.roleIds) {
      const newRoles = await this.prisma.role.findMany({
        where: { id: { in: patch.roleIds } },
        select: { name: true },
      });
      losesSuperAdmin = wasSuperAdmin && !newRoles.some((r) => r.name === 'SUPER_ADMIN');
    }
    if (before.isActive && wasSuperAdmin && (patch.isActive === false || losesSuperAdmin)) {
      await this.assertNotLastSuperAdmin(id);
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id },
          data: {
            ...(patch.email ? { email: patch.email.toLowerCase() } : {}),
            ...(patch.fullName ? { fullName: patch.fullName } : {}),
            ...(patch.language ? { language: patch.language } : {}),
            ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
          },
        });
        if (patch.roleIds) {
          await tx.userRole.deleteMany({ where: { userId: id } });
          await tx.userRole.createMany({
            data: [...new Set(patch.roleIds)].map((roleId) => ({ userId: id, roleId })),
          });
        }
        // Deactivation or a role change takes effect immediately: every session is signed out.
        if (patch.isActive === false || patch.roleIds)
          await this.sessions.revokeAllForUser(id, undefined, tx);
        await this.audit.record(
          {
            action: 'USER_UPDATED',
            entityType: 'User',
            entityId: id,
            actor: { userId: actor.id, username: actor.username },
            ctx,
            before: {
              email: before.email,
              fullName: before.fullName,
              language: before.language,
              isActive: before.isActive,
              roles: before.roles.map((r) => r.role.name),
            },
            after: { ...patch },
          },
          tx,
        );
      });
    } catch (error) {
      this.mapUnique(error);
    }
    return this.get(id);
  }

  /** Issues a new temporary password (shown once) and signs the user out everywhere. */
  async resetPassword(
    id: string,
    actor: UserActor,
    ctx: RequestContext,
  ): Promise<{ temporaryPassword: string }> {
    const user = await this.getRow(id);
    const temporaryPassword = generatePassword();
    const passwordHash = await this.passwords.hash(temporaryPassword);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id },
        data: { passwordHash, mustChangePassword: true, passwordChangedAt: new Date() },
      });
      await this.sessions.revokeAllForUser(id, undefined, tx);
      await this.audit.record(
        {
          action: 'USER_UPDATED',
          entityType: 'User',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          after: { event: 'PASSWORD_RESET' },
        },
        tx,
      );
    });
    await this.lockout.reset(user.username.toLowerCase());
    return { temporaryPassword };
  }

  /** For a user who lost their authenticator. */
  async resetMfa(id: string, actor: UserActor, ctx: RequestContext): Promise<void> {
    await this.getRow(id);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id },
        data: { mfaEnabled: false, mfaSecretEncrypted: null },
      });
      await this.sessions.revokeAllForUser(id, undefined, tx);
      await this.audit.record(
        {
          action: 'USER_UPDATED',
          entityType: 'User',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          after: { event: 'MFA_RESET' },
        },
        tx,
      );
    });
  }

  /** Clears a brute-force lock so the user can try again before the window ends. */
  async unlock(id: string, actor: UserActor, ctx: RequestContext): Promise<void> {
    const user = await this.getRow(id);
    await this.lockout.reset(user.username.toLowerCase());
    await this.audit.record({
      action: 'USER_UPDATED',
      entityType: 'User',
      entityId: id,
      actor: { userId: actor.id, username: actor.username },
      ctx,
      after: { event: 'UNLOCKED' },
    });
  }
}
