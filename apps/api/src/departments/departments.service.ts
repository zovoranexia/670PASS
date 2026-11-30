import { Injectable } from '@nestjs/common';
import { departmentSchema, type DepartmentInput } from '@670pass/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors/app-exception.js';
import type { RequestContext } from '../common/http/request-context.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

export const departmentPatchSchema = z.object({
  code: departmentSchema.shape.code.optional(),
  name: departmentSchema.shape.name.optional(),
  names: departmentSchema.shape.names,
  parentId: departmentSchema.shape.parentId,
});
export type DepartmentPatch = z.infer<typeof departmentPatchSchema>;

export interface DepartmentDto {
  id: string;
  code: string;
  name: string;
  names: Record<string, string> | null;
  parentId: string | null;
  personCount?: number;
}

export interface DepartmentNode extends DepartmentDto {
  children: DepartmentNode[];
}

type Actor = { id: string; username: string };
type Row = {
  id: string;
  code: string;
  name: string;
  namesJson: Prisma.JsonValue;
  parentId: string | null;
};

const toDto = (row: Row, personCount?: number): DepartmentDto => ({
  id: row.id,
  code: row.code,
  name: row.name,
  names: (row.namesJson as Record<string, string> | null) ?? null,
  parentId: row.parentId,
  ...(personCount === undefined ? {} : { personCount }),
});

@Injectable()
export class DepartmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<DepartmentDto[]> {
    const rows = await this.prisma.department.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { persons: true } } },
    });
    return rows.map((r) => toDto(r, r._count.persons));
  }

  /** The whole organisation as a tree, siblings sorted by name. */
  async tree(): Promise<DepartmentNode[]> {
    const flat = await this.list();
    const nodes = new Map<string, DepartmentNode>(flat.map((d) => [d.id, { ...d, children: [] }]));
    const roots: DepartmentNode[] = [];
    for (const node of nodes.values()) {
      const parent = node.parentId ? nodes.get(node.parentId) : undefined;
      (parent ? parent.children : roots).push(node);
    }
    return roots;
  }

  async get(id: string): Promise<DepartmentDto> {
    const row = await this.prisma.department.findUnique({ where: { id } });
    if (!row) throw AppException.notFound('DEPARTMENT_NOT_FOUND', 'errors.notFound');
    return toDto(row);
  }

  /** Finds a department by exact code (case-insensitive). */
  findByCode(code: string, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    return db.department.findFirst({ where: { code: { equals: code, mode: 'insensitive' } } });
  }

  /** Rejects making a department its own ancestor. */
  private async assertNoCycle(id: string, parentId: string): Promise<void> {
    let cursor: string | null = parentId;
    for (let depth = 0; cursor && depth < 100; depth++) {
      if (cursor === id)
        throw AppException.unprocessable('DEPARTMENT_CYCLE', 'errors.departmentCycle');
      const parent: { parentId: string | null } | null = await this.prisma.department.findUnique({
        where: { id: cursor },
        select: { parentId: true },
      });
      cursor = parent?.parentId ?? null;
    }
  }

  private async assertParentExists(parentId: string | null | undefined): Promise<void> {
    if (
      parentId &&
      !(await this.prisma.department.findUnique({ where: { id: parentId }, select: { id: true } }))
    ) {
      throw AppException.unprocessable('PARENT_NOT_FOUND', 'errors.notFound');
    }
  }

  async create(input: DepartmentInput, actor: Actor, ctx: RequestContext): Promise<DepartmentDto> {
    await this.assertParentExists(input.parentId);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const row = await tx.department.create({
          data: {
            code: input.code,
            name: input.name,
            namesJson: input.names ?? Prisma.DbNull,
            parentId: input.parentId ?? null,
          },
        });
        await this.audit.record(
          {
            action: 'SETTINGS_UPDATED',
            entityType: 'Department',
            entityId: row.id,
            actor: { userId: actor.id, username: actor.username },
            ctx,
            after: toDto(row),
          },
          tx,
        );
        return toDto(row);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw AppException.conflict('DEPARTMENT_CODE_TAKEN', 'errors.departmentCodeTaken');
      }
      throw error;
    }
  }

  async update(
    id: string,
    patch: DepartmentPatch,
    actor: Actor,
    ctx: RequestContext,
  ): Promise<DepartmentDto> {
    const before = await this.get(id);
    if (patch.parentId) {
      await this.assertParentExists(patch.parentId);
      await this.assertNoCycle(id, patch.parentId);
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const row = await tx.department.update({
          where: { id },
          data: {
            ...(patch.code ? { code: patch.code } : {}),
            ...(patch.name ? { name: patch.name } : {}),
            ...(patch.names !== undefined ? { namesJson: patch.names ?? Prisma.DbNull } : {}),
            ...(patch.parentId !== undefined ? { parentId: patch.parentId } : {}),
          },
        });
        await this.audit.record(
          {
            action: 'SETTINGS_UPDATED',
            entityType: 'Department',
            entityId: id,
            actor: { userId: actor.id, username: actor.username },
            ctx,
            before,
            after: toDto(row),
          },
          tx,
        );
        return toDto(row);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw AppException.conflict('DEPARTMENT_CODE_TAKEN', 'errors.departmentCodeTaken');
      }
      throw error;
    }
  }

  async remove(id: string, actor: Actor, ctx: RequestContext): Promise<void> {
    const dept = await this.prisma.department.findUnique({
      where: { id },
      include: { _count: { select: { persons: true, children: true } } },
    });
    if (!dept) throw AppException.notFound('DEPARTMENT_NOT_FOUND', 'errors.notFound');
    if (dept._count.children > 0)
      throw AppException.conflict('DEPARTMENT_HAS_CHILDREN', 'errors.departmentHasChildren');
    if (dept._count.persons > 0)
      throw AppException.conflict('DEPARTMENT_IN_USE', 'errors.departmentInUse');
    await this.prisma.$transaction(async (tx) => {
      await tx.department.delete({ where: { id } });
      await this.audit.record(
        {
          action: 'SETTINGS_UPDATED',
          entityType: 'Department',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          before: toDto(dept),
          after: { deleted: true },
        },
        tx,
      );
    });
  }
}
