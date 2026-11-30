import { Injectable } from '@nestjs/common';
import {
  AUDIT_ACTION_VALUES,
  paginationQuerySchema,
  isoDateSchema,
  type Paginated,
} from '@670pass/shared';
import { endOfIsoDate, startOfIsoDate } from '@670pass/i18n';
import { z } from 'zod';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditChainWriter, type AuditEntry } from './audit-writer.js';
import type { ChainVerification } from './hash-chain.js';

export const auditListQuerySchema = paginationQuerySchema.extend({
  action: z.enum(AUDIT_ACTION_VALUES).optional(),
  entityType: z.string().max(60).optional(),
  entityId: z.string().max(80).optional(),
  actorUserId: z.uuid().optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
});
export type AuditListQuery = z.infer<typeof auditListQuerySchema>;

export interface AuditLogDto {
  id: string;
  sequenceNo: string;
  actorUserId: string | null;
  actorUsername: string | null;
  actorIp: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  beforeJson: unknown;
  afterJson: unknown;
  prevHash: string;
  recordHash: string;
  createdAt: string;
}

@Injectable()
export class AuditService {
  private readonly writer = new AuditChainWriter();

  constructor(private readonly prisma: PrismaService) {}

  /** Pass the caller's transaction client to make the audit entry atomic with the change. */
  async record(entry: AuditEntry, tx?: Prisma.TransactionClient): Promise<void> {
    if (tx) await this.writer.append(tx, entry);
    else await this.writer.appendStandalone(this.prisma, entry);
  }

  async list(query: AuditListQuery): Promise<Paginated<AuditLogDto>> {
    const where: Prisma.AuditLogWhereInput = {
      ...(query.action ? { action: query.action } : {}),
      ...(query.entityType ? { entityType: query.entityType } : {}),
      ...(query.entityId ? { entityId: query.entityId } : {}),
      ...(query.actorUserId ? { actorUserId: query.actorUserId } : {}),
      ...(query.from || query.to
        ? {
            createdAt: {
              // Filter dates are Asia/Dili calendar days (inclusive).
              ...(query.from ? { gte: startOfIsoDate(query.from) } : {}),
              ...(query.to ? { lte: endOfIsoDate(query.to) } : {}),
            },
          }
        : {}),
      ...(query.search
        ? {
            OR: [
              { actorUsername: { contains: query.search, mode: 'insensitive' } },
              { entityType: { contains: query.search, mode: 'insensitive' } },
              { entityId: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { sequenceNo: query.sortDir === 'asc' ? 'asc' : 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return {
      items: rows.map((r) => ({
        id: r.id,
        sequenceNo: r.sequenceNo.toString(),
        actorUserId: r.actorUserId,
        actorUsername: r.actorUsername,
        actorIp: r.actorIp,
        action: r.action,
        entityType: r.entityType,
        entityId: r.entityId,
        beforeJson: r.beforeJson,
        afterJson: r.afterJson,
        prevHash: r.prevHash,
        recordHash: r.recordHash,
        createdAt: r.createdAt.toISOString(),
      })),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  verifyChain(): Promise<ChainVerification> {
    return this.writer.verify(this.prisma);
  }
}
