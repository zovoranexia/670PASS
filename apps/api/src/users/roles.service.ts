import { Injectable } from '@nestjs/common';
import {
  PERMISSION_VALUES,
  groupPermissionsByResource,
  hasAllPermissions,
  isPermission,
  type Permission,
} from '@670pass/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors/app-exception.js';
import type { RequestContext } from '../common/http/request-context.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

const permissionList = z
  .array(z.string().refine(isPermission, { message: 'validation.invalidValue' }))
  .min(1, { message: 'validation.required' })
  .max(PERMISSION_VALUES.length)
  .transform((list) => [...new Set(list)] as Permission[]);

export const roleCreateSchema = z.object({
  /** Stable machine code, e.g. KIOSK_OPERATOR */
  name: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z][A-Z0-9_]{2,39}$/, { message: 'validation.invalidCode' }),
  displayName: z
    .string()
    .trim()
    .min(1, { message: 'validation.required' })
    .max(80, { message: 'validation.tooLong' }),
  description: z.string().trim().max(300, { message: 'validation.tooLong' }).nullable().optional(),
  permissions: permissionList,
});
export type RoleCreateInput = z.infer<typeof roleCreateSchema>;

export const roleUpdateSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(1, { message: 'validation.required' })
    .max(80, { message: 'validation.tooLong' })
    .optional(),
  description: z.string().trim().max(300, { message: 'validation.tooLong' }).nullable().optional(),
  permissions: permissionList.optional(),
});
export type RoleUpdateInput = z.infer<typeof roleUpdateSchema>;

export interface RoleDto {
  id: string;
  name: string;
  displayName: string;
  description: string | null;
  isSystem: boolean;
  permissions: Permission[];
  userCount: number;
}

type Actor = { id: string; username: string; permissions: ReadonlySet<Permission> };

const include = {
  permissions: { include: { permission: true } },
  _count: { select: { users: true } },
} satisfies Prisma.RoleInclude;
type RoleRow = Prisma.RoleGetPayload<{ include: typeof include }>;

const toDto = (r: RoleRow): RoleDto => ({
  id: r.id,
  name: r.name,
  displayName: r.displayName,
  description: r.description,
  isSystem: r.isSystem,
  permissions: r.permissions
    .map((p) => p.permission.code)
    .filter(isPermission)
    .sort(),
  userCount: r._count.users,
});

@Injectable()
export class RolesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<RoleDto[]> {
    const rows = await this.prisma.role.findMany({
      include,
      orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
    });
    return rows.map(toDto);
  }

  /** The permission catalogue grouped by resource, for the role editor matrix. */
  catalogue() {
    return { permissions: [...PERMISSION_VALUES], groups: groupPermissionsByResource() };
  }

  private async getRow(id: string): Promise<RoleRow> {
    const row = await this.prisma.role.findUnique({ where: { id }, include });
    if (!row) throw AppException.notFound('ROLE_NOT_FOUND', 'errors.roleNotFound');
    return row;
  }

  /** Nobody may hand out permissions they do not hold themselves (no privilege escalation). */
  private assertCanGrant(actor: Actor, permissions: Permission[]) {
    if (!hasAllPermissions(actor.permissions, permissions)) {
      throw AppException.forbidden('ROLE_ESCALATION', 'errors.roleEscalation');
    }
  }

  private async permissionIds(codes: Permission[], tx: Prisma.TransactionClient) {
    const rows = await tx.permission.findMany({
      where: { code: { in: codes } },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  async create(input: RoleCreateInput, actor: Actor, ctx: RequestContext): Promise<RoleDto> {
    this.assertCanGrant(actor, input.permissions);
    try {
      const id = await this.prisma.$transaction(async (tx) => {
        const role = await tx.role.create({
          data: {
            name: input.name,
            displayName: input.displayName,
            description: input.description ?? null,
            isSystem: false,
          },
        });
        await tx.rolePermission.createMany({
          data: (await this.permissionIds(input.permissions, tx)).map((permissionId) => ({
            roleId: role.id,
            permissionId,
          })),
        });
        await this.audit.record(
          {
            action: 'ROLE_UPDATED',
            entityType: 'Role',
            entityId: role.id,
            actor: { userId: actor.id, username: actor.username },
            ctx,
            after: { event: 'CREATED', name: input.name, permissions: input.permissions },
          },
          tx,
        );
        return role.id;
      });
      return toDto(await this.getRow(id));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw AppException.conflict('ROLE_NAME_TAKEN', 'errors.roleNameTaken');
      }
      throw error;
    }
  }

  /** Built-in roles are fixed by the shipped permission matrix; only custom roles are editable. */
  async update(
    id: string,
    input: RoleUpdateInput,
    actor: Actor,
    ctx: RequestContext,
  ): Promise<RoleDto> {
    const before = await this.getRow(id);
    if (before.isSystem)
      throw AppException.conflict('ROLE_SYSTEM_IMMUTABLE', 'errors.roleSystemImmutable');
    if (input.permissions) this.assertCanGrant(actor, input.permissions);

    await this.prisma.$transaction(async (tx) => {
      await tx.role.update({
        where: { id },
        data: {
          ...(input.displayName ? { displayName: input.displayName } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
        },
      });
      if (input.permissions) {
        await tx.rolePermission.deleteMany({ where: { roleId: id } });
        await tx.rolePermission.createMany({
          data: (await this.permissionIds(input.permissions, tx)).map((permissionId) => ({
            roleId: id,
            permissionId,
          })),
        });
        // Existing sessions pick the change up on their next request (permissions load per request).
      }
      await this.audit.record(
        {
          action: 'ROLE_UPDATED',
          entityType: 'Role',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          before: { displayName: before.displayName, permissions: toDto(before).permissions },
          after: {
            event: 'UPDATED',
            displayName: input.displayName ?? before.displayName,
            permissions: input.permissions ?? toDto(before).permissions,
          },
        },
        tx,
      );
    });
    return toDto(await this.getRow(id));
  }

  async remove(id: string, actor: Actor, ctx: RequestContext): Promise<void> {
    const role = await this.getRow(id);
    if (role.isSystem)
      throw AppException.conflict('ROLE_SYSTEM_IMMUTABLE', 'errors.roleSystemImmutable');
    if (role._count.users > 0) throw AppException.conflict('ROLE_IN_USE', 'errors.roleInUse');
    await this.prisma.$transaction(async (tx) => {
      await tx.role.delete({ where: { id } });
      await this.audit.record(
        {
          action: 'ROLE_UPDATED',
          entityType: 'Role',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          before: toDto(role),
          after: { event: 'DELETED' },
        },
        tx,
      );
    });
  }
}
