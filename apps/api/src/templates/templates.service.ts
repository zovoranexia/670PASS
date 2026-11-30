import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  PERSON_CATEGORY_VALUES,
  getCardGeometry,
  type CardTemplateInput,
  type CardTemplateUpdateInput,
  type DesignDocument,
  type PersonCategory,
} from '@670pass/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors/app-exception.js';
import type { RequestContext } from '../common/http/request-context.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ImageService } from '../storage/image.service.js';
import { StorageService } from '../storage/storage.service.js';

type Actor = { id: string; username: string };
type Db = Prisma.TransactionClient | PrismaService;
type TemplateRow = Awaited<ReturnType<PrismaService['cardTemplate']['findUniqueOrThrow']>>;

export const templateListQuerySchema = z.object({
  category: z.enum(PERSON_CATEGORY_VALUES).optional(),
  active: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
export type TemplateListQuery = z.infer<typeof templateListQuerySchema>;

export interface TemplateSummaryDto {
  id: string;
  name: string;
  category: PersonCategory | null;
  orientation: 'LANDSCAPE' | 'PORTRAIT';
  widthMm: number;
  heightMm: number;
  dpi: number;
  isDefault: boolean;
  isActive: boolean;
  version: number;
  updatedAt: string;
}

export interface TemplateDto extends TemplateSummaryDto {
  frontDesign: unknown;
  backDesign: unknown;
  uvOverlay: unknown;
}

const summary = (t: TemplateRow): TemplateSummaryDto => ({
  id: t.id,
  name: t.name,
  category: t.category,
  orientation: t.orientation,
  widthMm: t.widthMm,
  heightMm: t.heightMm,
  dpi: t.dpi,
  isDefault: t.isDefault,
  isActive: t.isActive,
  version: t.version,
  updatedAt: t.updatedAt.toISOString(),
});

const full = (t: TemplateRow): TemplateDto => ({
  ...summary(t),
  frontDesign: t.frontDesignJson,
  backDesign: t.backDesignJson,
  uvOverlay: t.uvOverlayJson,
});

const ASSET_PREFIXES = ['assets/', 'branding/'];

@Injectable()
export class TemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly images: ImageService,
  ) {}

  async list(query: TemplateListQuery): Promise<TemplateSummaryDto[]> {
    const rows = await this.prisma.cardTemplate.findMany({
      where: {
        ...(query.category ? { category: query.category } : {}),
        ...(query.active === undefined ? {} : { isActive: query.active }),
      },
      orderBy: [{ category: 'asc' }, { name: 'asc' }],
    });
    return rows.map(summary);
  }

  async get(id: string): Promise<TemplateDto> {
    const row = await this.prisma.cardTemplate.findUnique({ where: { id } });
    if (!row) throw AppException.notFound('TEMPLATE_NOT_FOUND', 'errors.templateNotFound');
    return full(row);
  }

  /** Default template for a category, falling back to the global default. */
  async resolveForCategory(category: PersonCategory, db: Db = this.prisma): Promise<TemplateRow> {
    const specific = await db.cardTemplate.findFirst({
      where: { category, isDefault: true, isActive: true },
    });
    if (specific) return specific;
    const global = await db.cardTemplate.findFirst({
      where: { category: null, isDefault: true, isActive: true },
    });
    if (global) return global;
    throw AppException.notFound('TEMPLATE_NOT_FOUND', 'errors.templateNotFound');
  }

  async getActiveRow(id: string, db: Db = this.prisma): Promise<TemplateRow> {
    const row = await db.cardTemplate.findUnique({ where: { id } });
    if (!row || !row.isActive)
      throw AppException.notFound('TEMPLATE_NOT_FOUND', 'errors.templateNotFound');
    return row;
  }

  /** Image layers must point at uploaded assets — no dangling or arbitrary object keys. */
  private async assertAssetsExist(
    ...designs: Array<DesignDocument | null | undefined>
  ): Promise<void> {
    const keys = new Set<string>();
    for (const design of designs) {
      if (!design) continue;
      if (design.background.imageKey) keys.add(design.background.imageKey);
      for (const layer of design.layers) if (layer.type === 'image') keys.add(layer.assetKey);
    }
    for (const key of keys) {
      const valid = ASSET_PREFIXES.some((p) => key.startsWith(p)) && !key.includes('..');
      if (!valid || !(await this.storage.exists(key))) {
        throw AppException.unprocessable('TEMPLATE_ASSET_MISSING', 'errors.templateAssetMissing', {
          key,
        });
      }
    }
  }

  private async clearOtherDefaults(
    tx: Prisma.TransactionClient,
    category: PersonCategory | null,
    exceptId: string,
  ) {
    await tx.cardTemplate.updateMany({
      where: { category, isDefault: true, id: { not: exceptId } },
      data: { isDefault: false },
    });
  }

  async create(input: CardTemplateInput, actor: Actor, ctx: RequestContext): Promise<TemplateDto> {
    await this.assertAssetsExist(input.frontDesign, input.backDesign, input.uvOverlay);
    const geometry = getCardGeometry({ orientation: input.orientation });
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.cardTemplate.create({
        data: {
          name: input.name,
          category: input.category ?? null,
          orientation: input.orientation,
          widthMm: geometry.trim.widthMm,
          heightMm: geometry.trim.heightMm,
          dpi: geometry.dpi,
          frontDesignJson: input.frontDesign as unknown as Prisma.InputJsonValue,
          backDesignJson: input.backDesign as unknown as Prisma.InputJsonValue,
          uvOverlayJson: input.uvOverlay
            ? (input.uvOverlay as unknown as Prisma.InputJsonValue)
            : Prisma.DbNull,
          isActive: input.isActive,
          isDefault: false,
        },
      });
      if (input.isDefault && input.isActive) {
        await this.clearOtherDefaults(tx, created.category, created.id);
        await tx.cardTemplate.update({ where: { id: created.id }, data: { isDefault: true } });
      }
      const result = await tx.cardTemplate.findUniqueOrThrow({ where: { id: created.id } });
      await this.audit.record(
        {
          action: 'TEMPLATE_CREATED',
          entityType: 'CardTemplate',
          entityId: created.id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          after: summary(result),
        },
        tx,
      );
      return result;
    });
    return full(row);
  }

  async update(
    id: string,
    patch: CardTemplateUpdateInput,
    actor: Actor,
    ctx: RequestContext,
  ): Promise<TemplateDto> {
    const current = await this.prisma.cardTemplate.findUnique({ where: { id } });
    if (!current) throw AppException.notFound('TEMPLATE_NOT_FOUND', 'errors.templateNotFound');
    await this.assertAssetsExist(patch.frontDesign, patch.backDesign, patch.uvOverlay);

    const designChanged =
      patch.frontDesign !== undefined ||
      patch.backDesign !== undefined ||
      patch.uvOverlay !== undefined;
    const orientation = patch.orientation ?? current.orientation;
    const geometry = getCardGeometry({ orientation });
    const category = patch.category === undefined ? current.category : patch.category;
    const isActive = patch.isActive ?? current.isActive;
    const wantsDefault = patch.isDefault ?? current.isDefault;

    const row = await this.prisma.$transaction(async (tx) => {
      // A template can only be default while active; deactivating always drops the flag.
      const isDefault = isActive && wantsDefault;
      if (isDefault) await this.clearOtherDefaults(tx, category, id);
      const updated = await tx.cardTemplate.update({
        where: { id },
        data: {
          ...(patch.name ? { name: patch.name } : {}),
          category,
          orientation,
          widthMm: geometry.trim.widthMm,
          heightMm: geometry.trim.heightMm,
          ...(patch.frontDesign
            ? { frontDesignJson: patch.frontDesign as unknown as Prisma.InputJsonValue }
            : {}),
          ...(patch.backDesign
            ? { backDesignJson: patch.backDesign as unknown as Prisma.InputJsonValue }
            : {}),
          ...(patch.uvOverlay !== undefined
            ? {
                uvOverlayJson: patch.uvOverlay
                  ? (patch.uvOverlay as unknown as Prisma.InputJsonValue)
                  : Prisma.DbNull,
              }
            : {}),
          isActive,
          isDefault,
          ...(designChanged || patch.orientation ? { version: { increment: 1 } } : {}),
        },
      });
      await this.audit.record(
        {
          action: 'TEMPLATE_UPDATED',
          entityType: 'CardTemplate',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          before: summary(current),
          after: { ...summary(updated), designChanged },
        },
        tx,
      );
      return updated;
    });
    return full(row);
  }

  /** Deletes an unused template; one that issued cards reference is deactivated instead. */
  async remove(
    id: string,
    actor: Actor,
    ctx: RequestContext,
  ): Promise<{ deleted: boolean; deactivated: boolean }> {
    const current = await this.prisma.cardTemplate.findUnique({
      where: { id },
      include: { _count: { select: { cards: true } } },
    });
    if (!current) throw AppException.notFound('TEMPLATE_NOT_FOUND', 'errors.templateNotFound');
    const inUse = current._count.cards > 0;
    await this.prisma.$transaction(async (tx) => {
      if (inUse)
        await tx.cardTemplate.update({
          where: { id },
          data: { isActive: false, isDefault: false },
        });
      else await tx.cardTemplate.delete({ where: { id } });
      await this.audit.record(
        {
          action: 'TEMPLATE_UPDATED',
          entityType: 'CardTemplate',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          before: summary(current),
          after: inUse ? { isActive: false } : { deleted: true },
        },
        tx,
      );
    });
    return { deleted: !inUse, deactivated: inUse };
  }

  // ───────────────────────── designer assets ─────────────────────────

  async uploadAsset(file: Buffer): Promise<{ key: string }> {
    const key = `assets/${randomUUID()}.png`;
    await this.storage.put(key, await this.images.processAsset(file, 2048));
    return { key };
  }

  async getAsset(name: string) {
    if (!/^[0-9a-f-]{36}\.png$/.test(name))
      throw AppException.notFound('NOT_FOUND', 'errors.notFound');
    const asset = await this.storage.get(`assets/${name}`);
    if (!asset) throw AppException.notFound('NOT_FOUND', 'errors.notFound');
    return asset;
  }
}
