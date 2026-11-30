import { Injectable } from '@nestjs/common';
import { isExpired, todayIsoDate } from '@670pass/i18n';
import {
  base64UrlEncode,
  crlSigningInput,
  decodeOfflineQr,
  extractVerificationToken,
  isOfflineQr,
  OfflineQrError,
  type RevocationList,
  type VerificationOutcome,
} from '@670pass/shared';
import { AppException } from '../common/errors/app-exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { StorageService } from '../storage/storage.service.js';
import { SigningKeysService } from './signing-keys.service.js';

/** Deliberately minimal: what a security officer is allowed to see at a gate. */
export interface VerificationResult {
  outcome: VerificationOutcome;
  /** How the code was recognised */
  format: 'URL_OR_TOKEN' | 'OFFLINE_SIGNED';
  card: {
    serial: string;
    status: string;
    expiryDate: string | null;
    issuedDate: string | null;
  } | null;
  holder: { fullName: string; department: string; photoPath: string | null } | null;
}

const NOT_FOUND = (format: VerificationResult['format']): VerificationResult => ({
  outcome: 'NOT_FOUND',
  format,
  card: null,
  holder: null,
});

@Injectable()
export class VerificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly keys: SigningKeysService,
    private readonly storage: StorageService,
  ) {}

  private unsupported(): AppException {
    return AppException.unprocessable('UNSUPPORTED_CODE', 'verify.unsupportedCode');
  }

  /** Accepts whatever the scanner read: a verification URL, a bare token or an offline signed QR. */
  async scan(code: string, now: Date = new Date()): Promise<VerificationResult> {
    const text = code.trim();
    if (!text || text.length > 4096) throw this.unsupported();

    if (isOfflineQr(text)) {
      let decoded;
      try {
        decoded = decodeOfflineQr(text);
      } catch (error) {
        if (error instanceof OfflineQrError) throw this.unsupported();
        throw error;
      }
      const genuine = await this.keys.verify(
        decoded.payload.keyId,
        decoded.signingInput,
        decoded.signature,
      );
      if (!genuine)
        return { outcome: 'SIGNATURE_INVALID', format: 'OFFLINE_SIGNED', card: null, holder: null };
      const card = await this.prisma.idCard.findUnique({
        where: { cardSerialNo: decoded.payload.serial },
      });
      return card ? this.resultFor(card.id, 'OFFLINE_SIGNED', now) : NOT_FOUND('OFFLINE_SIGNED');
    }

    const token = extractVerificationToken(text);
    if (!token) throw this.unsupported();
    const card = await this.prisma.idCard.findUnique({
      where: { verificationToken: token },
      select: { id: true },
    });
    return card ? this.resultFor(card.id, 'URL_OR_TOKEN', now) : NOT_FOUND('URL_OR_TOKEN');
  }

  private async resultFor(
    cardId: string,
    format: VerificationResult['format'],
    now: Date,
  ): Promise<VerificationResult> {
    const [card, settings] = await Promise.all([
      this.prisma.idCard.findUniqueOrThrow({
        where: { id: cardId },
        include: {
          person: {
            select: {
              id: true,
              fullName: true,
              photoObjectKey: true,
              department: { select: { name: true } },
            },
          },
        },
      }),
      this.settings.getRow(),
    ]);
    const expiry = card.expiryDate?.toISOString().slice(0, 10) ?? null;
    const lapsed = expiry !== null && isExpired(expiry, now, settings.timezone);

    let outcome: VerificationOutcome;
    if (card.status === 'REVOKED') outcome = 'REVOKED';
    else if (card.status === 'EXPIRED' || (card.status === 'ISSUED' && lapsed)) outcome = 'EXPIRED';
    else if (card.status === 'ISSUED') outcome = 'VALID';
    else outcome = 'NOT_ISSUED';

    return {
      outcome,
      format,
      card: {
        serial: card.cardSerialNo,
        status: card.status,
        expiryDate: expiry,
        issuedDate: card.issueDate?.toISOString().slice(0, 10) ?? null,
      },
      holder: {
        fullName: card.person.fullName,
        department: card.person.department.name,
        photoPath: card.person.photoObjectKey
          ? `/api/v1/verify/photo/${card.verificationToken}`
          : null,
      },
    };
  }

  /** Portrait for the scanner screen, addressed by the (unguessable) token — never by person id. */
  async photoForToken(token: string) {
    const card = await this.prisma.idCard.findUnique({
      where: { verificationToken: token },
      select: { person: { select: { id: true, photoObjectKey: true } } },
    });
    if (!card?.person.photoObjectKey)
      throw AppException.notFound('PHOTO_NOT_FOUND', 'errors.notFound');
    const asset = await this.storage.get(`persons/${card.person.id}/photo-thumb.jpg`);
    if (!asset) throw AppException.notFound('PHOTO_NOT_FOUND', 'errors.notFound');
    return asset;
  }

  /**
   * Certificate Revocation List for offline scanners: every revoked card that physically exists,
   * signed with the active Ed25519 key so a scanner can trust a cached copy.
   */
  async revocationList(now: Date = new Date()) {
    const [revoked, key] = await Promise.all([
      this.prisma.idCard.findMany({
        where: { status: 'REVOKED', printedAt: { not: null } },
        select: { cardSerialNo: true },
        orderBy: { cardSerialNo: 'asc' },
      }),
      this.keys.getActive(),
    ]);
    const crl: RevocationList = {
      v: 1,
      keyId: key.keyId,
      issuedAt: now.toISOString(),
      revokedSerials: revoked.map((r) => r.cardSerialNo),
    };
    const { signature } = await this.keys.sign(crlSigningInput(crl));
    return { crl, signature: base64UrlEncode(signature), today: todayIsoDate(now) };
  }

  async publicKeys() {
    return { keys: await this.keys.listPublic() };
  }
}
