import { Inject, Injectable } from '@nestjs/common';
import type { LicenseFile, LicenseStatus } from '@670pass/shared';
import { diffIsoDates, toIsoDate } from '@670pass/i18n';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors/app-exception.js';
import type { RequestContext } from '../common/http/request-context.js';
import { APP_CONFIG, type AppConfig } from '../config/env.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { computeFingerprint, readMachineId } from './fingerprint.js';
import { verifyLicense, type LicenseFailure, type LicenseVerification } from './license-verify.js';

export interface LicenseState {
  status: LicenseStatus;
  /** No valid licence installed: the evaluation cap applies */
  evaluationMode: boolean;
  licensedOrgName: string | null;
  maxActiveProfiles: number;
  activeProfiles: number;
  profileLimitReached: boolean;
  features: string[];
  issuedAt: string | null;
  slaExpiresAt: string | null;
  /** Calendar days (Asia/Dili) until the support period ends; negative once expired */
  daysUntilSlaExpiry: number | null;
  /** Show the non-intrusive renewal banner to administrators */
  bannerRequired: boolean;
  /** Automatic update checks are disabled once the support period has ended */
  updatesAllowed: boolean;
  hardwareFingerprint: string;
  lastVerifiedAt: string | null;
  /** Why the installed licence is INVALID, if it is */
  failure: LicenseFailure | null;
}

const FAILURE_KEYS: Record<LicenseFailure, { code: string; key: string }> = {
  MALFORMED: { code: 'LICENSE_INVALID', key: 'errors.licenseInvalid' },
  UNKNOWN_KEY: { code: 'LICENSE_INVALID', key: 'errors.licenseInvalid' },
  BAD_SIGNATURE: { code: 'LICENSE_INVALID', key: 'errors.licenseInvalid' },
  FINGERPRINT_MISMATCH: {
    code: 'LICENSE_FINGERPRINT_MISMATCH',
    key: 'errors.licenseFingerprintMismatch',
  },
};

@Injectable()
export class LicenseService {
  private fingerprint: string | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  getHardwareFingerprint(): string {
    this.fingerprint ??= computeFingerprint(
      readMachineId(this.config.machineIdPath),
      this.config.licenseFingerprintSalt,
    );
    return this.fingerprint;
  }

  private verify(file: unknown, now = new Date()): LicenseVerification {
    return verifyLicense(file, {
      publicKeys: this.config.licensePublicKeys,
      hardwareFingerprint: this.getHardwareFingerprint(),
      now,
    });
  }

  countActiveProfiles(db: Prisma.TransactionClient | PrismaService = this.prisma): Promise<number> {
    return db.person.count({ where: { status: 'ACTIVE' } });
  }

  /**
   * Re-verifies the stored licence on every read, so a changed server, a removed vendor key, a
   * tampered DB row or an elapsed support period is reflected immediately.
   */
  async getState(now = new Date()): Promise<LicenseState> {
    const [record, activeProfiles] = await Promise.all([
      this.prisma.licenseRecord.findFirst({ where: { isCurrent: true } }),
      this.countActiveProfiles(),
    ]);
    const fingerprint = this.getHardwareFingerprint();

    if (!record) {
      return this.state({
        verification: null,
        record: null,
        activeProfiles,
        fingerprint,
        now,
        failure: null,
      });
    }

    const verification = this.verify(
      { payload: record.licensePayloadJson, signature: record.signature },
      now,
    );
    if (verification.status !== record.status) {
      await this.prisma.licenseRecord.update({
        where: { id: record.id },
        data: { status: verification.status, lastVerifiedAt: now },
      });
    }
    return this.state({
      verification,
      record,
      activeProfiles,
      fingerprint,
      now,
      failure: verification.failure ?? null,
    });
  }

  private state(args: {
    verification: LicenseVerification | null;
    record: {
      licensedOrgName: string;
      maxActiveProfiles: number;
      issuedAt: Date;
      slaExpiresAt: Date;
      lastVerifiedAt: Date;
    } | null;
    activeProfiles: number;
    fingerprint: string;
    now: Date;
    failure: LicenseFailure | null;
  }): LicenseState {
    const { verification, record, activeProfiles, fingerprint, now } = args;
    const usable = verification !== null && verification.status !== 'INVALID';
    const max = usable && record ? record.maxActiveProfiles : this.config.unlicensedProfileCap;
    const slaExpired = verification?.slaExpired ?? false;
    return {
      status: verification?.status ?? 'INVALID',
      evaluationMode: !usable,
      licensedOrgName: usable && record ? record.licensedOrgName : null,
      maxActiveProfiles: max,
      activeProfiles,
      profileLimitReached: activeProfiles >= max,
      features: usable && verification.payload ? [...verification.payload.features] : [],
      issuedAt: record?.issuedAt.toISOString() ?? null,
      slaExpiresAt: record?.slaExpiresAt.toISOString() ?? null,
      daysUntilSlaExpiry: record
        ? diffIsoDates(toIsoDate(now), toIsoDate(record.slaExpiresAt))
        : null,
      bannerRequired: slaExpired,
      updatesAllowed: usable && !slaExpired,
      hardwareFingerprint: fingerprint,
      lastVerifiedAt: record?.lastVerifiedAt.toISOString() ?? null,
      failure: args.failure,
    };
  }

  async hasFeature(feature: string): Promise<boolean> {
    return (await this.getState()).features.includes(feature);
  }

  /**
   * Blocks activating more profiles than licensed (or than the evaluation cap). Only *creating
   * new active profiles* is ever blocked — existing profiles, cards, printing and verification
   * keep working whatever the licence state.
   */
  async assertCanActivateProfiles(additional = 1): Promise<void> {
    const state = await this.getState();
    if (state.activeProfiles + additional > state.maxActiveProfiles) {
      throw new AppException(403, 'LICENSE_LIMIT', 'errors.licenseLimit', undefined, {
        active: state.activeProfiles,
        max: state.maxActiveProfiles,
        evaluationMode: state.evaluationMode,
      });
    }
  }

  async upload(
    file: LicenseFile,
    actor: { id: string; username: string },
    ctx: RequestContext,
  ): Promise<LicenseState> {
    const now = new Date();
    const verification = this.verify(file, now);
    if (verification.status === 'INVALID' || !verification.payload) {
      const mapped = FAILURE_KEYS[verification.failure ?? 'MALFORMED'];
      throw AppException.unprocessable(mapped.code, mapped.key);
    }
    const payload = verification.payload;

    await this.prisma.$transaction(async (tx) => {
      await tx.licenseRecord.updateMany({ where: { isCurrent: true }, data: { isCurrent: false } });
      await tx.licenseRecord.create({
        data: {
          licensePayloadJson: payload as unknown as Prisma.InputJsonValue,
          signature: file.signature,
          hardwareFingerprint: payload.hardwareFingerprint,
          licensedOrgName: payload.licensedOrgName,
          maxActiveProfiles: payload.maxActiveProfiles,
          issuedAt: new Date(payload.issuedAt),
          slaExpiresAt: new Date(payload.slaExpiresAt),
          lastVerifiedAt: now,
          status: verification.status,
          isCurrent: true,
          uploadedById: actor.id,
        },
      });
      await this.audit.record(
        {
          action: 'LICENSE_UPLOADED',
          entityType: 'License',
          actor: { userId: actor.id, username: actor.username },
          ctx,
          after: {
            licensedOrgName: payload.licensedOrgName,
            maxActiveProfiles: payload.maxActiveProfiles,
            slaExpiresAt: payload.slaExpiresAt,
            features: payload.features,
            status: verification.status,
          },
        },
        tx,
      );
    });
    return this.getState(now);
  }
}
