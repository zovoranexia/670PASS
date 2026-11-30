import { Injectable } from '@nestjs/common';
import {
  base64UrlEncode,
  buildVerifyUrl,
  encodeOfflineQr,
  offlineQrSigningInput,
  type OfflineQrPayload,
  type VerificationMode,
} from '@670pass/shared';
import { AppException } from '../common/errors/app-exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { SigningKeysService } from './signing-keys.service.js';

export interface QrContent {
  mode: VerificationMode;
  /** The exact text to encode in the QR symbol */
  content: string;
}

const dateOnly = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Builds the text embedded in a card's QR code according to the configured verification mode:
 *   LAN_ONLY         https://<internal host>/verify/<token>
 *   OFFLINE_ED25519  670P1.<signed compact payload>   (no employee numbers, verifiable offline)
 *   HYBRID_PUBLIC    https://<public verifier>/verify/<token>
 */
@Injectable()
export class QrService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly keys: SigningKeysService,
  ) {}

  async contentForCard(cardId: string): Promise<QrContent> {
    const card = await this.prisma.idCard.findUnique({
      where: { id: cardId },
      include: { person: { include: { department: true } } },
    });
    if (!card) throw AppException.notFound('CARD_NOT_FOUND', 'errors.cardNotFound');
    const s = await this.settings.getRow();

    if (s.verificationMode === 'LAN_ONLY') {
      if (!s.verificationBaseUrl) {
        throw AppException.unprocessable(
          'VERIFICATION_BASE_URL_REQUIRED',
          'errors.verificationBaseUrlRequired',
        );
      }
      return {
        mode: s.verificationMode,
        content: buildVerifyUrl(s.verificationBaseUrl, card.verificationToken),
      };
    }

    if (s.verificationMode === 'HYBRID_PUBLIC') {
      if (!s.hybridPublicEndpoint) {
        throw AppException.unprocessable(
          'HYBRID_ENDPOINT_REQUIRED',
          'validation.hybridEndpointRequired',
        );
      }
      return {
        mode: s.verificationMode,
        content: buildVerifyUrl(s.hybridPublicEndpoint, card.verificationToken),
      };
    }

    if (!card.expiryDate)
      throw AppException.unprocessable('CARD_EXPIRY_MISSING', 'errors.cardExpiryInPast');
    const key = await this.keys.getActive();
    const payload: OfflineQrPayload = {
      v: 1,
      serial: card.cardSerialNo,
      name: card.person.fullName,
      dept: card.person.department.name,
      expiry: dateOnly(card.expiryDate),
      keyId: key.keyId,
    };
    const { signature } = await this.keys.sign(offlineQrSigningInput(payload));
    // Cache the latest signature on the card (audit / troubleshooting aid).
    await this.prisma.idCard.update({
      where: { id: card.id },
      data: { ed25519Signature: base64UrlEncode(signature), signingKeyId: key.keyId },
    });
    return { mode: s.verificationMode, content: encodeOfflineQr(payload, signature) };
  }
}
