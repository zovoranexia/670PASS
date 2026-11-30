import { Injectable } from '@nestjs/common';
import {
  systemSettingsPatchSchema,
  systemSettingsSchema,
  type SystemSettingsPatch,
} from '@670pass/shared';
import { AuditService } from '../audit/audit.service.js';
import { CryptoContext, CryptoService } from '../common/crypto/crypto.service.js';
import { AppException } from '../common/errors/app-exception.js';
import type { RequestContext } from '../common/http/request-context.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ImageService } from '../storage/image.service.js';
import { StorageService } from '../storage/storage.service.js';

export const LOGO_KEY = 'branding/logo.png';
export const FAVICON_KEY = 'branding/favicon.png';
const BRANDING_ROUTE = '/api/v1/branding';

type SettingsRow = Awaited<ReturnType<PrismaService['systemSettings']['findUniqueOrThrow']>>;

/** Settings as exposed over the API: the encrypted hybrid key is replaced by a boolean. */
export interface SettingsDto {
  orgName: string;
  orgShortName: string;
  logoUrl: string | null;
  faviconUrl: string | null;
  primaryColor: string;
  secondaryColor: string;
  idNumberPrefix: string;
  idNumberFormat: string;
  defaultLanguage: string;
  timezone: string;
  verificationMode: string;
  verificationBaseUrl: string | null;
  hybridPublicEndpoint: string | null;
  hybridApiKeyConfigured: boolean;
  enforceStrictMakerChecker: boolean;
  updatedAt: string;
}

export function toSettingsDto(row: SettingsRow): SettingsDto {
  return {
    orgName: row.orgName,
    orgShortName: row.orgShortName,
    logoUrl: row.logoUrl,
    faviconUrl: row.faviconUrl,
    primaryColor: row.primaryColor,
    secondaryColor: row.secondaryColor,
    idNumberPrefix: row.idNumberPrefix,
    idNumberFormat: row.idNumberFormat,
    defaultLanguage: row.defaultLanguage,
    timezone: row.timezone,
    verificationMode: row.verificationMode,
    verificationBaseUrl: row.verificationBaseUrl,
    hybridPublicEndpoint: row.hybridPublicEndpoint,
    hybridApiKeyConfigured: Boolean(row.hybridApiKeyEncrypted),
    enforceStrictMakerChecker: row.enforceStrictMakerChecker,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface SettingsChange {
  before: SettingsRow;
  after: SettingsRow;
}

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
    private readonly storage: StorageService,
    private readonly images: ImageService,
  ) {}

  /** Raw row for internal use (never returned to clients). */
  async getRow(db: Prisma.TransactionClient | PrismaService = this.prisma): Promise<SettingsRow> {
    const row = await db.systemSettings.findUnique({ where: { id: 1 } });
    if (!row) throw AppException.notFound('SETTINGS_MISSING', 'errors.notFound');
    return row;
  }

  async get(): Promise<SettingsDto> {
    return toSettingsDto(await this.getRow());
  }

  /** Decrypted key for outbound hybrid pushes. Null when not configured. */
  async getHybridApiKey(): Promise<string | null> {
    const row = await this.getRow();
    return row.hybridApiKeyEncrypted
      ? this.crypto.decrypt(row.hybridApiKeyEncrypted, CryptoContext.settingsHybridApiKey)
      : null;
  }

  /**
   * Merges the patch into the current settings, validates the RESULT (cross-field rules such as
   * "hybrid mode needs an endpoint") and records a secret-free before/after in the audit chain.
   */
  async patch(
    input: SystemSettingsPatch,
    actor: { id: string; username: string },
    ctx: RequestContext,
  ): Promise<{ settings: SettingsDto; change: SettingsChange }> {
    const patch = systemSettingsPatchSchema.parse(input);
    const current = await this.getRow();

    const merged = systemSettingsSchema.parse({
      orgName: current.orgName,
      orgShortName: current.orgShortName,
      logoUrl: current.logoUrl,
      faviconUrl: current.faviconUrl,
      primaryColor: current.primaryColor,
      secondaryColor: current.secondaryColor,
      idNumberPrefix: current.idNumberPrefix,
      idNumberFormat: current.idNumberFormat,
      defaultLanguage: current.defaultLanguage,
      timezone: current.timezone,
      verificationMode: current.verificationMode,
      verificationBaseUrl: current.verificationBaseUrl,
      hybridPublicEndpoint: current.hybridPublicEndpoint,
      enforceStrictMakerChecker: current.enforceStrictMakerChecker,
      ...patch,
    });

    const { hybridApiKey, ...rest } = merged;
    let hybridApiKeyEncrypted = current.hybridApiKeyEncrypted;
    if (patch.hybridApiKey === null) hybridApiKeyEncrypted = null;
    else if (hybridApiKey) {
      hybridApiKeyEncrypted = this.crypto.encrypt(hybridApiKey, CryptoContext.settingsHybridApiKey);
    }
    if (merged.verificationMode === 'HYBRID_PUBLIC' && !hybridApiKeyEncrypted) {
      throw AppException.unprocessable('HYBRID_KEY_REQUIRED', 'errors.hybridKeyRequired');
    }

    const after = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.systemSettings.update({
        where: { id: 1 },
        data: {
          ...rest,
          logoUrl: current.logoUrl,
          faviconUrl: current.faviconUrl,
          verificationBaseUrl: rest.verificationBaseUrl ?? null,
          hybridPublicEndpoint: rest.hybridPublicEndpoint ?? null,
          hybridApiKeyEncrypted,
          updatedById: actor.id,
        },
      });
      await this.audit.record(
        {
          action: 'SETTINGS_UPDATED',
          entityType: 'SystemSettings',
          entityId: '1',
          actor: { userId: actor.id, username: actor.username },
          ctx,
          before: { ...toSettingsDto(current) },
          after: { ...toSettingsDto(updated) },
        },
        tx,
      );
      return updated;
    });
    return { settings: toSettingsDto(after), change: { before: current, after } };
  }

  // ───────────────────────── branding assets ─────────────────────────

  async setLogo(
    kind: 'logo' | 'favicon',
    file: Buffer,
    actor: { id: string; username: string },
    ctx: RequestContext,
  ): Promise<SettingsDto> {
    const processed = await this.images.processAsset(file, kind === 'logo' ? 512 : 128);
    const key = kind === 'logo' ? LOGO_KEY : FAVICON_KEY;
    await this.storage.put(key, processed);
    const field = kind === 'logo' ? 'logoUrl' : 'faviconUrl';
    // The version query string busts browser caches when the asset changes.
    const url = `${BRANDING_ROUTE}/${kind}?v=${Date.now()}`;
    const before = await this.getRow();
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.systemSettings.update({
        where: { id: 1 },
        data: { [field]: url, updatedById: actor.id },
      });
      await this.audit.record(
        {
          action: 'SETTINGS_UPDATED',
          entityType: 'SystemSettings',
          entityId: '1',
          actor: { userId: actor.id, username: actor.username },
          ctx,
          before: { [field]: before[field] },
          after: { [field]: url },
        },
        tx,
      );
      return row;
    });
    return toSettingsDto(updated);
  }

  async clearLogo(
    kind: 'logo' | 'favicon',
    actor: { id: string; username: string },
    ctx: RequestContext,
  ): Promise<SettingsDto> {
    await this.storage.delete(kind === 'logo' ? LOGO_KEY : FAVICON_KEY);
    const field = kind === 'logo' ? 'logoUrl' : 'faviconUrl';
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.systemSettings.update({
        where: { id: 1 },
        data: { [field]: null, updatedById: actor.id },
      });
      await this.audit.record(
        {
          action: 'SETTINGS_UPDATED',
          entityType: 'SystemSettings',
          entityId: '1',
          actor: { userId: actor.id, username: actor.username },
          ctx,
          after: { [field]: null },
        },
        tx,
      );
      return row;
    });
    return toSettingsDto(updated);
  }

  async getBrandingAsset(kind: 'logo' | 'favicon') {
    return this.storage.get(kind === 'logo' ? LOGO_KEY : FAVICON_KEY);
  }
}
