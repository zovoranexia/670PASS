import { readFile } from 'node:fs/promises';
import { Inject, Injectable } from '@nestjs/common';
import { addDaysToIsoDate, todayIsoDate } from '@670pass/i18n';
import { hasPermission, type Permission } from '@670pass/shared';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../config/env.js';
import { ConsumablesService } from '../consumables/consumables.service.js';
import { LicenseService } from '../licensing/license.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';

const STALE_BACKUP_MS = 36 * 3_600_000;
const AGENT_ONLINE_WINDOW_MS = 2 * 60_000;

/** Shape written by deploy/scripts/backup.sh after every run. */
export const backupStatusFileSchema = z.object({
  status: z.enum(['ok', 'failed']),
  timestamp: z.iso.datetime({ offset: true }),
  sizeBytes: z.number().int().min(0).optional(),
  integrity: z.enum(['verified', 'unverified']).optional(),
  file: z.string().optional(),
  message: z.string().max(500).optional(),
});

export interface BackupHealth {
  status: 'ok' | 'failed' | 'unknown';
  lastBackupAt: string | null;
  sizeBytes: number | null;
  integrity: 'verified' | 'unverified' | null;
  /** True when the last backup is older than 36 hours */
  stale: boolean;
  message: string | null;
}

@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly consumables: ConsumablesService,
    private readonly license: LicenseService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async backupHealth(now: Date = new Date()): Promise<BackupHealth> {
    const unknown: BackupHealth = {
      status: 'unknown',
      lastBackupAt: null,
      sizeBytes: null,
      integrity: null,
      stale: false,
      message: null,
    };
    try {
      const parsed = backupStatusFileSchema.parse(
        JSON.parse(await readFile(this.config.backupStatusFile, 'utf8')),
      );
      const at = new Date(parsed.timestamp);
      return {
        status: parsed.status,
        lastBackupAt: at.toISOString(),
        sizeBytes: parsed.sizeBytes ?? null,
        integrity: parsed.integrity ?? null,
        stale: now.getTime() - at.getTime() > STALE_BACKUP_MS,
        message: parsed.message ?? null,
      };
    } catch {
      return unknown;
    }
  }

  /** KPI tiles and health widgets for the executive dashboard, trimmed to what the caller may see. */
  async summary(granted: ReadonlySet<Permission>, now: Date = new Date()) {
    const tz = (await this.settings.getRow()).timezone;
    const today = todayIsoDate(now, tz);
    const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

    const [
      activePersons,
      activeCards,
      pendingApprovals,
      printQueue,
      expiring30,
      lowStock,
      agentsOnline,
      agentsTotal,
    ] = await Promise.all([
      this.prisma.person.count({ where: { status: 'ACTIVE' } }),
      this.prisma.idCard.count({ where: { status: 'ISSUED' } }),
      this.prisma.idCard.count({ where: { status: 'PENDING_APPROVAL' } }),
      this.prisma.idCard.count({
        where: { status: { in: ['APPROVED', 'QUEUED_PRINT', 'PRINTING'] } },
      }),
      this.prisma.idCard.count({
        where: {
          status: { in: ['ISSUED', 'PRINTED'] },
          expiryDate: { gte: day(today), lte: day(addDaysToIsoDate(today, 30)) },
        },
      }),
      this.consumables.lowStock().then((l) => l.length),
      this.prisma.printAgent.count({
        where: {
          status: 'ONLINE',
          lastHeartbeatAt: { gte: new Date(now.getTime() - AGENT_ONLINE_WINDOW_MS) },
        },
      }),
      this.prisma.printAgent.count({ where: { status: { not: 'REVOKED' } } }),
    ]);

    const licenseState = hasPermission(granted, 'license:read')
      ? await this.license.getState(now)
      : null;
    return {
      generatedAt: now.toISOString(),
      kpi: {
        activePersons,
        activeCards,
        pendingApprovals,
        printQueue,
        expiring30,
        lowStock,
        agentsOnline,
        agentsTotal,
      },
      backup: hasPermission(granted, 'backup:read') ? await this.backupHealth(now) : null,
      license: licenseState
        ? {
            status: licenseState.status,
            evaluationMode: licenseState.evaluationMode,
            bannerRequired: licenseState.bannerRequired,
            slaExpiresAt: licenseState.slaExpiresAt,
            activeProfiles: licenseState.activeProfiles,
            maxActiveProfiles: licenseState.maxActiveProfiles,
            nearLimit:
              licenseState.maxActiveProfiles > 0 &&
              licenseState.activeProfiles / licenseState.maxActiveProfiles >= 0.9,
          }
        : null,
    };
  }
}
