import { Inject, Injectable } from '@nestjs/common';
import {
  DEFAULT_TIMEZONE,
  ldapConfigSchema,
  personCreateSchema,
  type LdapConfigInput,
  type LdapTestOverride,
} from '@670pass/shared';
import { AuditService } from '../../audit/audit.service.js';
import { CryptoContext, CryptoService } from '../../common/crypto/crypto.service.js';
import { AppException } from '../../common/errors/app-exception.js';
import { zodIssueToKey } from '../../common/errors/zod-i18n.js';
import type { RequestContext } from '../../common/http/request-context.js';
import { KV_STORE, type KeyValueStore } from '../../common/kv/kv-store.js';
import { Prisma } from '../../generated/prisma/client.js';
import { normalizeKey } from '../../imports/import-columns.js';
import { JOB_DISPATCHER, type JobDispatcher } from '../../jobs/job-dispatcher.js';
import { LicenseService } from '../../licensing/license.service.js';
import {
  PersonsService,
  type LicenseBudget,
  type PersonActor,
  type PersonSyncRow,
} from '../../persons/persons.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  LDAP_DIRECTORY,
  type LdapDirectory,
  type LdapEntry,
  type LdapRuntimeConfig,
} from './ldap-directory.js';

export const LDAP_SCHEDULE_ID = 'ldap-sync';
const LOCK_KEY = 'ldap:sync:lock';
const LOCK_TTL_SECONDS = 30 * 60;
/** Refuse to suspend more than this share of directory-sourced people in one run. */
const SAFETY_BRAKE_RATIO = 0.2;
const SAFETY_BRAKE_MIN = 5;
const MAX_REPORTED_ERRORS = 50;

export interface LdapSyncSummary {
  dryRun: boolean;
  fetched: number;
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  failed: number;
  suspended: number;
  /** Set when the missing-people safety brake aborted the suspension step */
  safetyBrake: boolean;
  errors: Array<{ identifier: string; key: string }>;
  syncLogId: string;
}

export type PublicLdapConfig = Omit<LdapConfigInput, 'bindPassword'> & {
  bindPasswordConfigured: boolean;
};

const slug = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'DEPT';

@Injectable()
export class LdapService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly persons: PersonsService,
    private readonly license: LicenseService,
    @Inject(LDAP_DIRECTORY) private readonly directory: LdapDirectory,
    @Inject(JOB_DISPATCHER) private readonly jobs: JobDispatcher,
    @Inject(KV_STORE) private readonly kv: KeyValueStore,
  ) {}

  // ───────────────────────── configuration ─────────────────────────

  private connector() {
    return this.prisma.integrationConnector.findFirst({ where: { type: 'LDAP' } });
  }

  async getConfig(): Promise<PublicLdapConfig | null> {
    const row = await this.connector();
    if (!row) return null;
    return {
      ...ldapConfigSchema.omit({ bindPassword: true }).parse(row.configJson),
      bindPasswordConfigured: Boolean(row.secretEncrypted),
    };
  }

  /** The bind password is write-only: omit it to keep the stored one. */
  async saveConfig(
    input: LdapConfigInput,
    actor: { id: string; username: string },
    ctx: RequestContext,
  ): Promise<PublicLdapConfig> {
    const existing = await this.connector();
    const { bindPassword, ...config } = input;
    if (!bindPassword && !existing?.secretEncrypted) {
      throw AppException.unprocessable('LDAP_PASSWORD_REQUIRED', 'validation.required');
    }
    const secretEncrypted = bindPassword
      ? this.crypto.encrypt(bindPassword, CryptoContext.connectorSecret)
      : (existing?.secretEncrypted ?? null);

    await this.prisma.$transaction(async (tx) => {
      const data = {
        name: 'LDAP / Active Directory',
        type: 'LDAP' as const,
        enabled: config.enabled,
        configJson: config as unknown as Prisma.InputJsonValue,
        secretEncrypted,
        scheduleCron: config.schedule ?? null,
      };
      const row = existing
        ? await tx.integrationConnector.update({ where: { id: existing.id }, data })
        : await tx.integrationConnector.create({ data });
      await this.audit.record(
        {
          action: 'INTEGRATION_UPDATED',
          entityType: 'IntegrationConnector',
          entityId: row.id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          after: {
            type: 'LDAP',
            host: config.host,
            baseDn: config.baseDn,
            enabled: config.enabled,
            schedule: config.schedule ?? null,
            passwordChanged: Boolean(bindPassword),
          },
        },
        tx,
      );
    });
    await this.applySchedule(config.enabled ? (config.schedule ?? null) : null);
    return { ...config, bindPasswordConfigured: true };
  }

  /** (Re)registers or removes the BullMQ repeatable job so changes take effect without a restart. */
  async applySchedule(cron: string | null): Promise<void> {
    if (cron)
      await this.jobs.schedule(
        LDAP_SCHEDULE_ID,
        'ldap-sync',
        {},
        { cron, timezone: DEFAULT_TIMEZONE },
      );
    else await this.jobs.unschedule(LDAP_SCHEDULE_ID);
  }

  /** Called once at start-up to restore the schedule from the database. */
  async restoreSchedule(): Promise<void> {
    const row = await this.connector();
    await this.applySchedule(row?.enabled ? row.scheduleCron : null);
  }

  private async runtimeConfig(
    override?: LdapTestOverride,
  ): Promise<{ cfg: LdapConfigInput; runtime: LdapRuntimeConfig }> {
    const row = await this.connector();
    if (!row && !override)
      throw AppException.unprocessable('LDAP_NOT_CONFIGURED', 'errors.integrationNotConfigured');
    const stored = row
      ? ldapConfigSchema.omit({ bindPassword: true }).parse(row.configJson)
      : undefined;
    const cfg = ldapConfigSchema.parse({ ...stored, ...override });
    const password =
      override?.bindPassword ??
      (row?.secretEncrypted
        ? this.crypto.decrypt(row.secretEncrypted, CryptoContext.connectorSecret)
        : '');
    if (!password)
      throw AppException.unprocessable('LDAP_PASSWORD_REQUIRED', 'validation.required');
    const m = cfg.attributeMapping;
    return {
      cfg,
      runtime: {
        host: cfg.host,
        port: cfg.port,
        useLdaps: cfg.useLdaps,
        verifyCertificate: cfg.verifyCertificate,
        baseDn: cfg.baseDn,
        bindDn: cfg.bindDn,
        bindPassword: password,
        userFilter: cfg.userFilter,
        attributes: [...new Set(Object.values(m))],
      },
    };
  }

  async testConnection(override?: LdapTestOverride) {
    const { runtime } = await this.runtimeConfig(override);
    try {
      return { ok: true as const, ...(await this.directory.test(runtime)) };
    } catch (error) {
      throw AppException.unprocessable(
        'LDAP_CONNECTION_FAILED',
        'errors.ldapConnectionFailed',
        undefined,
        { reason: (error as Error).message.slice(0, 200) },
      );
    }
  }

  // ───────────────────────── synchronisation ─────────────────────────

  private pick(entry: LdapEntry, attribute: string): string | undefined {
    const wanted = attribute.toLowerCase();
    const key = Object.keys(entry).find((k) => k.toLowerCase() === wanted);
    const value = key ? entry[key] : undefined;
    const text = Array.isArray(value) ? value[0] : value;
    return text?.trim() ? text.trim() : undefined;
  }

  /** Runs one full synchronisation. `dryRun` reports what would change without touching people. */
  async sync(
    options: { dryRun: boolean; scheduled?: boolean },
    actor: PersonActor,
    ctx: RequestContext | null,
  ): Promise<LdapSyncSummary> {
    const { cfg, runtime } = await this.runtimeConfig();
    if (options.scheduled && !cfg.enabled)
      throw AppException.conflict('LDAP_DISABLED', 'errors.integrationNotConfigured');
    if ((await this.kv.incr(LOCK_KEY, LOCK_TTL_SECONDS)) !== 1) {
      throw AppException.conflict('SYNC_RUNNING', 'errors.syncRunning');
    }

    const log = await this.prisma.syncLog.create({
      data: { source: 'LDAP', status: 'RUNNING', dryRun: options.dryRun, triggeredById: actor.id },
    });
    const summary: LdapSyncSummary = {
      dryRun: options.dryRun,
      fetched: 0,
      created: 0,
      updated: 0,
      unchanged: 0,
      skipped: 0,
      failed: 0,
      suspended: 0,
      safetyBrake: false,
      errors: [],
      syncLogId: log.id,
    };
    const fail = (identifier: string, key: string) => {
      summary.failed++;
      if (summary.errors.length < MAX_REPORTED_ERRORS) summary.errors.push({ identifier, key });
    };

    try {
      const departments = new Map<string, string>(); // normalised code/name -> id
      for (const d of await this.prisma.department.findMany({
        select: { id: true, code: true, name: true },
      })) {
        departments.set(normalizeKey(d.code), d.id);
        if (!departments.has(normalizeKey(d.name))) departments.set(normalizeKey(d.name), d.id);
      }
      const state = await this.license.getState();
      const budget: LicenseBudget = {
        remaining: Math.max(0, state.maxActiveProfiles - state.activeProfiles),
      };
      const seenExternalIds = new Set<string>();
      const m = cfg.attributeMapping;

      const resolveDepartment = async (name: string | undefined): Promise<string | null> => {
        const label = name ?? 'Unassigned';
        const known = departments.get(normalizeKey(label));
        if (known) return known;
        if (!cfg.autoCreateDepartments) return null;
        if (options.dryRun) return 'dry-run-new-department';
        let code = slug(label);
        for (let n = 2; await this.prisma.department.findFirst({ where: { code } }); n++)
          code = `${slug(label).slice(0, 36)}-${n}`;
        const created = await this.prisma.department.create({
          data: { code, name: label.slice(0, 120) },
        });
        departments.set(normalizeKey(label), created.id);
        departments.set(normalizeKey(code), created.id);
        return created.id;
      };

      summary.fetched = await this.directory.fetchUsers(runtime, async (entry) => {
        const externalId = this.pick(entry, m.externalId);
        const number = this.pick(entry, m.employeeOrMemberNo);
        const identifier = number ?? externalId ?? String(entry.dn);
        if (externalId) seenExternalIds.add(externalId);
        if (!number) return fail(identifier, 'errors.ldapMissingEmployeeNo');

        const departmentId = await resolveDepartment(this.pick(entry, m.department));
        if (!departmentId) return fail(identifier, 'errors.departmentUnknown');

        const candidate = {
          externalId: externalId ?? null,
          employeeOrMemberNo: number,
          fullName: this.pick(entry, m.fullName) ?? '',
          titleOrRank: this.pick(entry, m.titleOrRank) ?? null,
          departmentId:
            options.dryRun && departmentId === 'dry-run-new-department'
              ? '00000000-0000-4000-8000-000000000000'
              : departmentId,
          category: cfg.defaultCategory,
          email: this.pick(entry, m.email) ?? null,
          phone: this.pick(entry, m.phone) ?? null,
        };
        const parsed = personCreateSchema.safeParse(candidate);
        if (!parsed.success) return fail(identifier, zodIssueToKey(parsed.error.issues[0]!));

        const row: PersonSyncRow = {
          externalId: parsed.data.externalId ?? null,
          employeeOrMemberNo: parsed.data.employeeOrMemberNo,
          fullName: parsed.data.fullName,
          titleOrRank: parsed.data.titleOrRank ?? null,
          departmentId: candidate.departmentId,
          category: parsed.data.category,
          email: parsed.data.email ?? null,
          phone: parsed.data.phone ?? null,
          status: 'ACTIVE',
        };

        if (options.dryRun) {
          const existing = await this.prisma.person.findFirst({
            where: {
              OR: [
                ...(row.externalId ? [{ externalId: row.externalId }] : []),
                { employeeOrMemberNo: row.employeeOrMemberNo },
              ],
            },
            select: { status: true },
          });
          if (!existing || existing.status !== 'ACTIVE') {
            if (budget.remaining <= 0) return fail(identifier, 'errors.licenseLimit');
            budget.remaining--;
          }
          if (existing) summary.updated++;
          else summary.created++;
          return;
        }

        try {
          const outcome = await this.persons.upsertFromSource(row, 'LDAP', actor, ctx, { budget });
          if (outcome.action === 'CREATED') summary.created++;
          else if (outcome.action === 'UPDATED') summary.updated++;
          else if (outcome.action === 'UNCHANGED') summary.unchanged++;
          else summary.skipped++;
        } catch (error) {
          fail(identifier, error instanceof AppException ? error.messageKey : 'errors.internal');
        }
      });

      // People previously created from the directory that are no longer in it.
      if (cfg.missingPolicy === 'SUSPEND' && summary.fetched > 0) {
        const mine = await this.prisma.person.findMany({
          where: { syncSource: 'LDAP', status: 'ACTIVE', externalId: { not: null } },
          select: { id: true, externalId: true, employeeOrMemberNo: true },
        });
        const missing = mine.filter((p) => !seenExternalIds.has(p.externalId!));
        if (missing.length > Math.max(SAFETY_BRAKE_MIN, mine.length * SAFETY_BRAKE_RATIO)) {
          summary.safetyBrake = true;
          if (summary.errors.length < MAX_REPORTED_ERRORS)
            summary.errors.push({
              identifier: `${missing.length}/${mine.length}`,
              key: 'errors.ldapSafetyBrake',
            });
        } else {
          for (const person of missing) {
            if (!options.dryRun) {
              await this.persons.changeStatus(
                person.id,
                { status: 'SUSPENDED', reason: 'Removed from directory' },
                actor,
                ctx,
                'LDAP',
              );
            }
            summary.suspended++;
          }
        }
      }

      const status = options.dryRun
        ? 'DRY_RUN'
        : summary.safetyBrake || summary.failed > 0
          ? summary.created + summary.updated + summary.unchanged > 0
            ? 'PARTIAL'
            : 'FAILED'
          : 'SUCCESS';
      await this.prisma.syncLog.update({
        where: { id: log.id },
        data: {
          status,
          finishedAt: new Date(),
          createdCount: summary.created,
          updatedCount: summary.updated,
          skippedCount: summary.unchanged + summary.skipped,
          failedCount: summary.failed,
          errorsJson: summary.errors as unknown as Prisma.InputJsonValue,
        },
      });
      if (!options.dryRun) {
        await this.audit.record({
          action: 'PERSON_SYNCED',
          entityType: 'IntegrationConnector',
          entityId: log.id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          after: {
            created: summary.created,
            updated: summary.updated,
            unchanged: summary.unchanged,
            failed: summary.failed,
            suspended: summary.suspended,
            safetyBrake: summary.safetyBrake,
          },
        });
        await this.prisma.integrationConnector.updateMany({
          where: { type: 'LDAP' },
          data: { lastRunAt: new Date() },
        });
      }
      return summary;
    } catch (error) {
      await this.prisma.syncLog.update({
        where: { id: log.id },
        data: {
          status: 'FAILED',
          finishedAt: new Date(),
          errorsJson: [
            { key: 'errors.ldapConnectionFailed', reason: (error as Error).message.slice(0, 300) },
          ] as unknown as Prisma.InputJsonValue,
        },
      });
      if (error instanceof AppException) throw error;
      throw AppException.unprocessable(
        'LDAP_CONNECTION_FAILED',
        'errors.ldapConnectionFailed',
        undefined,
        { reason: (error as Error).message.slice(0, 200) },
      );
    } finally {
      await this.kv.del(LOCK_KEY);
    }
  }

  async syncLogs(limit = 50) {
    const rows = await this.prisma.syncLog.findMany({
      orderBy: { startedAt: 'desc' },
      take: Math.min(limit, 200),
    });
    return rows.map((r) => ({
      id: r.id,
      source: r.source,
      status: r.status,
      dryRun: r.dryRun,
      startedAt: r.startedAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
      created: r.createdCount,
      updated: r.updatedCount,
      skipped: r.skippedCount,
      failed: r.failedCount,
      errors: r.errorsJson,
    }));
  }
}
