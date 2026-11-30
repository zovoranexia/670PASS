import { Injectable } from '@nestjs/common';
import { createEmptyDesign, designDocumentSchema, type DesignDocument } from '@670pass/shared';
import {
  enumLabel,
  formatIsoDate,
  todayIsoDate,
  type Locale,
  normalizeLocale,
} from '@670pass/i18n';
import { AppException } from '../common/errors/app-exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { StorageService } from '../storage/storage.service.js';
import { QrService } from '../verification/qr.service.js';
import { CardRenderer } from './card-renderer.js';

export type RenderSide = 'front' | 'back' | 'uv';

const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** Loads a card's data from the database / storage and renders its 300 DPI artwork. */
@Injectable()
export class CardRenderService {
  private readonly renderer = new CardRenderer();

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly storage: StorageService,
    private readonly qr: QrService,
  ) {}

  private parse(value: unknown): DesignDocument {
    const parsed = designDocumentSchema.safeParse(value);
    return parsed.success ? parsed.data : createEmptyDesign();
  }

  /**
   * Renders one side of a card exactly as it would be printed. `uv` returns null when the
   * template has no UV overlay.
   */
  async render(cardId: string, side: RenderSide): Promise<Buffer | null> {
    const card = await this.prisma.idCard.findUnique({
      where: { id: cardId },
      include: { person: { include: { department: true } }, template: true },
    });
    if (!card) throw AppException.notFound('CARD_NOT_FOUND', 'errors.cardNotFound');

    const doc =
      side === 'front'
        ? this.parse(card.template.frontDesignJson)
        : side === 'back'
          ? this.parse(card.template.backDesignJson)
          : card.template.uvOverlayJson
            ? this.parse(card.template.uvOverlayJson)
            : null;
    if (!doc) return null;

    const s = await this.settings.getRow();
    const locale: Locale = normalizeLocale(s.defaultLanguage) ?? 'en';
    const names = (card.person.department.namesJson ?? null) as Record<string, string> | null;
    const issue = iso(card.issueDate) ?? todayIsoDate(new Date(), s.timezone);
    const expiry = iso(card.expiryDate);

    const [photo, signature, qr] = await Promise.all([
      card.person.photoObjectKey
        ? this.storage.get(`persons/${card.person.id}/photo.jpg`)
        : Promise.resolve(null),
      card.person.signatureObjectKey
        ? this.storage.get(`persons/${card.person.id}/signature.png`)
        : Promise.resolve(null),
      this.qr.contentForCard(card.id),
    ]);

    return this.renderer.render({
      orientation: card.template.orientation,
      doc,
      uv: side === 'uv',
      values: {
        fullName: card.person.fullName,
        employeeOrMemberNo: card.person.employeeOrMemberNo,
        titleOrRank: card.person.titleOrRank ?? '',
        department: names?.[locale]?.trim() || card.person.department.name,
        issueDate: formatIsoDate(issue, locale, 'medium'),
        expiryDate: expiry ? formatIsoDate(expiry, locale, 'medium') : '',
        cardSerialNo: card.cardSerialNo,
        category: enumLabel(locale, 'personCategory', card.person.category),
        bloodType: card.person.bloodType ?? '',
        orgName: s.orgName,
      },
      photo: photo?.data ?? null,
      signature: signature?.data ?? null,
      qrContent: qr.content,
      loadAsset: async (key) => {
        // only template assets and branding may be referenced from a design
        if (!/^(assets|branding)\/[\w.-]+$/.test(key)) return null;
        return (await this.storage.get(key))?.data ?? null;
      },
    });
  }
}
