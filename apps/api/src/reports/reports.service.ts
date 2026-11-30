import { Injectable } from '@nestjs/common';
import {
  endOfIsoDate,
  enumLabel,
  startOfIsoDate,
  toZonedIsoString,
  translate,
  type Locale,
} from '@670pass/i18n';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors/app-exception.js';
import type { RequestContext } from '../common/http/request-context.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { toCsv, type CsvCell } from './csv.js';

export const REPORT_KINDS = [
  'issued-cards',
  'reprint-log',
  'consumable-usage',
  'audit-trail',
] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

const MAX_ROWS = 100_000;

export interface ReportRange {
  from?: string;
  to?: string;
}

export interface GeneratedReport {
  filename: string;
  csv: string;
  rows: number;
}

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '');

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private range(field: string, range: ReportRange) {
    if (!range.from && !range.to) return {};
    return {
      [field]: {
        ...(range.from ? { gte: startOfIsoDate(range.from) } : {}),
        ...(range.to ? { lte: endOfIsoDate(range.to) } : {}),
      },
    };
  }

  /** Generates a CSV in the caller's language and records the export in the audit chain. */
  async generate(
    kind: ReportKind,
    range: ReportRange,
    locale: Locale,
    actor: { id: string; username: string },
    ctx: RequestContext,
  ): Promise<GeneratedReport> {
    const t = (key: string) => translate(locale, key);
    let headers: string[];
    let rows: CsvCell[][];

    switch (kind) {
      case 'issued-cards': {
        const cards = await this.prisma.idCard.findMany({
          where: {
            issuedAt: { not: null },
            ...this.range('issuedAt', range),
          } as Prisma.IdCardWhereInput,
          include: {
            person: { include: { department: true } },
            issuedBy: { select: { fullName: true } },
          },
          orderBy: { issuedAt: 'asc' },
          take: MAX_ROWS,
        });
        headers = [
          'cards.serialNo',
          'persons.fields.fullName',
          'persons.fields.employeeOrMemberNo',
          'persons.fields.department',
          'persons.fields.category',
          'cards.issueDate',
          'cards.expiryDate',
          'common.status',
          'cards.issuedAt',
          'cards.createdBy',
        ].map(t);
        rows = cards.map((c) => [
          c.cardSerialNo,
          c.person.fullName,
          c.person.employeeOrMemberNo,
          c.person.department.name,
          enumLabel(locale, 'personCategory', c.person.category),
          day(c.issueDate),
          day(c.expiryDate),
          enumLabel(locale, 'cardStatus', c.status),
          c.issuedAt ? toZonedIsoString(c.issuedAt) : '',
          c.issuedBy?.fullName ?? '',
        ]);
        break;
      }
      case 'reprint-log': {
        const cards = await this.prisma.idCard.findMany({
          where: {
            previousCardId: { not: null },
            ...this.range('createdAt', range),
          } as Prisma.IdCardWhereInput,
          include: {
            person: true,
            previous: { select: { cardSerialNo: true } },
            createdBy: { select: { fullName: true } },
          },
          orderBy: { createdAt: 'asc' },
          take: MAX_ROWS,
        });
        headers = [
          'common.date',
          'persons.fields.fullName',
          'persons.fields.employeeOrMemberNo',
          'cards.previousCard',
          'cards.serialNo',
          'cards.reprintReason',
          'common.status',
          'cards.createdBy',
        ].map(t);
        rows = cards.map((c) => [
          toZonedIsoString(c.createdAt),
          c.person.fullName,
          c.person.employeeOrMemberNo,
          c.previous?.cardSerialNo ?? '',
          c.cardSerialNo,
          enumLabel(locale, 'reprintReason', c.reprintReason),
          enumLabel(locale, 'cardStatus', c.status),
          c.createdBy.fullName,
        ]);
        break;
      }
      case 'consumable-usage': {
        const lines = await this.prisma.consumableLedger.findMany({
          where: this.range('createdAt', range) as Prisma.ConsumableLedgerWhereInput,
          include: { stock: { select: { name: true } } },
          orderBy: { createdAt: 'asc' },
          take: MAX_ROWS,
        });
        headers = [
          'common.date',
          'consumables.item',
          'consumables.change',
          'consumables.balance',
          'common.reason',
          'common.notes',
        ].map(t);
        rows = lines.map((l) => [
          toZonedIsoString(l.createdAt),
          l.stock.name,
          l.delta,
          l.balanceAfter,
          enumLabel(locale, 'consumableLedgerReason', l.reason),
          l.note ?? '',
        ]);
        break;
      }
      case 'audit-trail': {
        const entries = await this.prisma.auditLog.findMany({
          where: this.range('createdAt', range) as Prisma.AuditLogWhereInput,
          orderBy: { sequenceNo: 'asc' },
          take: MAX_ROWS,
        });
        headers = [
          'audit.sequence',
          'audit.time',
          'audit.actor',
          'audit.action',
          'audit.entity',
          'audit.ip',
          'audit.hash',
        ].map(t);
        rows = entries.map((e) => [
          e.sequenceNo.toString(),
          toZonedIsoString(e.createdAt),
          e.actorUsername ?? '',
          enumLabel(locale, 'auditAction', e.action),
          `${e.entityType}${e.entityId ? `:${e.entityId}` : ''}`,
          e.actorIp ?? '',
          e.recordHash,
        ]);
        break;
      }
      default:
        throw AppException.notFound('REPORT_NOT_FOUND', 'errors.notFound');
    }

    await this.audit.record({
      action: 'REPORT_EXPORTED',
      entityType: 'Report',
      entityId: kind,
      actor: { userId: actor.id, username: actor.username },
      ctx,
      after: {
        kind,
        rows: rows.length,
        from: range.from ?? null,
        to: range.to ?? null,
        format: 'csv',
      },
    });
    return {
      filename: `670pass-${kind}-${toZonedIsoString(new Date()).slice(0, 10)}.csv`,
      csv: toCsv(headers, rows),
      rows: rows.length,
    };
  }
}
