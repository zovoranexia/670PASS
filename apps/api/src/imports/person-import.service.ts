import { Injectable } from '@nestjs/common';
import { translate, type Locale } from '@670pass/i18n';
import {
  BLOOD_TYPE_VALUES,
  personCreateSchema,
  type PersonCategory,
  type PersonStatus,
} from '@670pass/shared';
import ExcelJS from 'exceljs';
import { AppException } from '../common/errors/app-exception.js';
import { zodIssueToKey } from '../common/errors/zod-i18n.js';
import type { RequestContext } from '../common/http/request-context.js';
import { Prisma } from '../generated/prisma/client.js';
import { LicenseService } from '../licensing/license.service.js';
import {
  PersonsService,
  type LicenseBudget,
  type PersonActor,
  type PersonSyncRow,
} from '../persons/persons.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import {
  EXAMPLE_ROW,
  IMPORT_COLUMNS,
  REQUIRED_COLUMNS,
  normalizeDate,
  normalizeKey,
  resolveCategory,
  resolveColumn,
  resolveStatus,
  templateGuide,
  type ImportColumn,
} from './import-columns.js';
import { parseSpreadsheet } from './spreadsheet.js';

export type ImportRowAction = 'CREATE' | 'UPDATE' | 'UNCHANGED' | 'SKIP' | 'ERROR';

export interface ImportRowResult {
  line: number;
  employeeOrMemberNo: string;
  action: ImportRowAction;
  /** i18n message keys (validation.* / errors.*) */
  errors: Array<{ column: string | null; key: string; params?: Record<string, string | number> }>;
}

export interface ImportSummary {
  dryRun: boolean;
  total: number;
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  failed: number;
  duplicatesInFile: number;
  rows: ImportRowResult[];
  rowsTruncated: boolean;
  syncLogId: string | null;
}

const MAX_RETURNED_ROWS = 5_000;
const MAX_LOGGED_ERRORS = 200;
type RowError = ImportRowResult['errors'][number];

@Injectable()
export class PersonImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly persons: PersonsService,
    private readonly license: LicenseService,
    private readonly audit: AuditService,
  ) {}

  // ───────────────────────── template download ─────────────────────────

  async buildTemplate(
    locale: Locale,
    format: 'csv' | 'xlsx',
  ): Promise<{ filename: string; contentType: string; data: Buffer }> {
    const header = [...IMPORT_COLUMNS];
    const example = IMPORT_COLUMNS.map((c) => EXAMPLE_ROW[c]);
    if (format === 'csv') {
      const esc = (v: string) => (/[",\r\n;]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
      const text = `\uFEFF${[header, example].map((r) => r.map(esc).join(',')).join('\r\n')}\r\n`;
      return {
        filename: 'persons-import-template.csv',
        contentType: 'text/csv; charset=utf-8',
        data: Buffer.from(text, 'utf8'),
      };
    }
    const workbook = new ExcelJS.Workbook();
    workbook.creator = '670PASS';
    const data = workbook.addWorksheet('Data');
    data.addRow(header).font = { bold: true };
    data.addRow(example);
    data.columns.forEach((col) => (col.width = 22));
    data.views = [{ state: 'frozen', ySplit: 1 }];

    const guide = workbook.addWorksheet(
      translate(locale, 'integrations.import.title')
        .slice(0, 28)
        .replace(/[\\/?*[\]:]/g, ' '),
    );
    guide.addRow([
      'Column',
      translate(locale, 'common.name'),
      translate(locale, 'common.required'),
      'Values',
      'Example',
    ]).font = { bold: true };
    for (const row of templateGuide(locale))
      guide.addRow([row.column, row.label, row.required ? '✔' : '', row.allowed, row.example]);
    guide.columns.forEach((col) => (col.width = 28));
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    return {
      filename: 'persons-import-template.xlsx',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      data: buffer,
    };
  }

  // ───────────────────────── validation + import ─────────────────────────

  private async departmentResolver() {
    const departments = await this.prisma.department.findMany({
      select: { id: true, code: true, name: true },
    });
    const byKey = new Map<string, string>();
    for (const d of departments) {
      byKey.set(normalizeKey(d.code), d.id);
      if (!byKey.has(normalizeKey(d.name))) byKey.set(normalizeKey(d.name), d.id);
    }
    return (value: string) => byKey.get(normalizeKey(value)) ?? null;
  }

  /**
   * Parses and validates the whole file first (dry run) so the operator sees every problem at once;
   * with `dryRun: false` the valid rows are then committed one transaction each.
   */
  async run(
    file: { buffer: Buffer },
    options: { dryRun: boolean; updateExisting: boolean },
    actor: PersonActor,
    ctx: RequestContext,
  ): Promise<ImportSummary> {
    const sheet = await parseSpreadsheet(file);

    const columnOf = sheet.headers.map(resolveColumn);
    const missing = REQUIRED_COLUMNS.filter((c) => !columnOf.includes(c));
    if (missing.length > 0) {
      throw AppException.unprocessable('IMPORT_COLUMNS_MISSING', 'errors.importColumnsMissing', {
        columns: missing.join(', '),
      });
    }

    const resolveDepartment = await this.departmentResolver();
    const seen = new Set<string>();
    const results: ImportRowResult[] = [];
    const prepared: Array<{ index: number; row: PersonSyncRow }> = [];
    let duplicatesInFile = 0;

    for (const { line, cells } of sheet.rows) {
      const get = (column: ImportColumn) => {
        const i = columnOf.indexOf(column);
        return i === -1 ? '' : (cells[i] ?? '');
      };
      const errors: RowError[] = [];
      const number = get('employeeOrMemberNo');
      const result: ImportRowResult = { line, employeeOrMemberNo: number, action: 'ERROR', errors };
      results.push(result);

      if (number) {
        const key = number.toLowerCase();
        if (seen.has(key)) {
          duplicatesInFile++;
          errors.push({ column: 'employeeOrMemberNo', key: 'errors.duplicateInFile' });
        }
        seen.add(key);
      }

      const departmentId = resolveDepartment(get('departmentCode'));
      if (!departmentId)
        errors.push({
          column: 'departmentCode',
          key: 'errors.departmentUnknown',
          params: { value: get('departmentCode') },
        });

      const category = resolveCategory(get('category'));
      if (!category) errors.push({ column: 'category', key: 'validation.invalidValue' });

      const statusText = get('status');
      const status = statusText ? resolveStatus(statusText) : 'ACTIVE';
      if (!status) errors.push({ column: 'status', key: 'validation.invalidValue' });

      const dates: Record<'joinDate' | 'contractEndDate', string | null> = {
        joinDate: null,
        contractEndDate: null,
      };
      for (const column of ['joinDate', 'contractEndDate'] as const) {
        const raw = get(column);
        if (raw) {
          dates[column] = normalizeDate(raw);
          if (!dates[column]) errors.push({ column, key: 'validation.invalidDate' });
        }
      }

      const bloodRaw = get('bloodType').toUpperCase().replace(/\s/g, '');
      if (bloodRaw && !(BLOOD_TYPE_VALUES as readonly string[]).includes(bloodRaw)) {
        errors.push({ column: 'bloodType', key: 'validation.invalidValue' });
      }

      if (departmentId && category && status) {
        const candidate = {
          externalId: get('externalId') || null,
          employeeOrMemberNo: number,
          fullName: get('fullName'),
          titleOrRank: get('titleOrRank') || null,
          departmentId,
          category,
          email: get('email') || null,
          phone: get('phone') || null,
          nationalIdNo: get('nationalIdNo') || null,
          bloodType: bloodRaw || null,
          emergencyContact: get('emergencyContact') || null,
          joinDate: dates.joinDate,
          contractEndDate: dates.contractEndDate,
        };
        const parsed = personCreateSchema.safeParse(candidate);
        if (!parsed.success) {
          for (const issue of parsed.error.issues) {
            errors.push({ column: String(issue.path[0] ?? ''), key: zodIssueToKey(issue) });
          }
        } else if (errors.length === 0) {
          const p = parsed.data;
          prepared.push({
            index: results.length - 1,
            row: {
              externalId: p.externalId ?? null,
              employeeOrMemberNo: p.employeeOrMemberNo,
              fullName: p.fullName,
              titleOrRank: p.titleOrRank ?? null,
              departmentId: p.departmentId,
              category: p.category as PersonCategory,
              email: p.email ?? null,
              phone: p.phone ?? null,
              nationalIdNo: p.nationalIdNo ?? null,
              bloodType: p.bloodType ?? null,
              emergencyContact: p.emergencyContact ?? null,
              joinDate: p.joinDate ?? null,
              contractEndDate: p.contractEndDate ?? null,
              status: status as PersonStatus,
            },
          });
        }
      }
    }

    // Capacity left under the licence: every NEW or re-activated ACTIVE profile consumes one slot.
    const state = await this.license.getState();
    const budget: LicenseBudget = {
      remaining: Math.max(0, state.maxActiveProfiles - state.activeProfiles),
    };

    let created = 0;
    let updated = 0;
    let unchanged = 0;
    let skipped = 0;
    let failed = 0;

    for (const { index, row } of prepared) {
      const result = results[index]!;
      const existing = await this.prisma.person.findFirst({
        where: {
          OR: [
            ...(row.externalId ? [{ externalId: row.externalId }] : []),
            { employeeOrMemberNo: row.employeeOrMemberNo },
          ],
        },
        select: { status: true },
      });

      const consumesSlot =
        (row.status ?? 'ACTIVE') === 'ACTIVE' && (!existing || existing.status !== 'ACTIVE');
      if (consumesSlot && budget.remaining <= 0) {
        result.errors.push({ column: null, key: 'errors.licenseLimit' });
        failed++;
        continue;
      }
      if (existing && !options.updateExisting) {
        result.action = 'SKIP';
        skipped++;
        continue;
      }

      if (options.dryRun) {
        if (consumesSlot) budget.remaining--;
        result.action = existing ? 'UPDATE' : 'CREATE';
        if (existing) updated++;
        else created++;
        continue;
      }

      try {
        const outcome = await this.persons.upsertFromSource(row, 'CSV', actor, ctx, {
          updateExisting: options.updateExisting,
          budget,
        });
        result.action =
          outcome.action === 'CREATED'
            ? 'CREATE'
            : outcome.action === 'UPDATED'
              ? 'UPDATE'
              : outcome.action === 'UNCHANGED'
                ? 'UNCHANGED'
                : 'SKIP';
        if (outcome.action === 'CREATED') created++;
        else if (outcome.action === 'UPDATED') updated++;
        else if (outcome.action === 'UNCHANGED') unchanged++;
        else skipped++;
      } catch (error) {
        result.action = 'ERROR';
        result.errors.push(
          error instanceof AppException
            ? {
                column: null,
                key: error.messageKey,
                params: error.params as Record<string, string | number> | undefined,
              }
            : { column: null, key: 'errors.internal' },
        );
        failed++;
      }
    }

    // Rows that never passed validation were not attempted; count them as failures.
    const attempted = new Set(prepared.map((p) => p.index));
    failed += results.filter((_, i) => !attempted.has(i)).length;

    const logged = results.filter((r) => r.errors.length > 0).slice(0, MAX_LOGGED_ERRORS);
    const syncLog = await this.prisma.syncLog.create({
      data: {
        source: 'CSV',
        status: options.dryRun
          ? 'DRY_RUN'
          : failed === 0
            ? 'SUCCESS'
            : created + updated > 0
              ? 'PARTIAL'
              : 'FAILED',
        dryRun: options.dryRun,
        finishedAt: new Date(),
        createdCount: created,
        updatedCount: updated,
        skippedCount: skipped + unchanged,
        failedCount: failed,
        errorsJson: logged as unknown as Prisma.InputJsonValue,
        triggeredById: actor.id,
      },
    });

    if (!options.dryRun) {
      await this.audit.record({
        action: 'PERSON_IMPORTED',
        entityType: 'Import',
        entityId: syncLog.id,
        actor: { userId: actor.id, username: actor.username },
        ctx,
        after: { created, updated, unchanged, skipped, failed, rows: sheet.rows.length },
      });
    }

    return {
      dryRun: options.dryRun,
      total: sheet.rows.length,
      created,
      updated,
      unchanged,
      skipped,
      failed,
      duplicatesInFile,
      rows: results.slice(0, MAX_RETURNED_ROWS),
      rowsTruncated: results.length > MAX_RETURNED_ROWS,
      syncLogId: syncLog.id,
    };
  }
}
