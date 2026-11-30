import { Injectable } from '@nestjs/common';
import { getZonedParts } from '@670pass/i18n';
import { formatCardSerial } from '@670pass/shared';
import type { Prisma } from '../generated/prisma/client.js';

/**
 * Allocates gapless-per-scope serial numbers from an atomic database counter. The scope follows
 * the configured format: `{YYYY}` restarts the sequence every year, `{MM}` every month, and a
 * format with neither keeps one running sequence per prefix.
 */
@Injectable()
export class CardSerialService {
  async next(
    tx: Prisma.TransactionClient,
    settings: { idNumberPrefix: string; idNumberFormat: string; timezone: string },
    now: Date = new Date(),
  ): Promise<string> {
    const { year, month } = getZonedParts(now, settings.timezone);
    const perYear = /\{YYYY\}|\{YY\}/.test(settings.idNumberFormat);
    const perMonth = /\{MM\}/.test(settings.idNumberFormat);
    const scope = `serial:${settings.idNumberPrefix}:${perYear || perMonth ? year : '-'}:${perMonth ? month : '-'}`;

    const counter = await tx.serialCounter.upsert({
      where: { scope },
      create: { scope, value: 1 },
      update: { value: { increment: 1 } },
    });
    return formatCardSerial(settings.idNumberFormat, {
      prefix: settings.idNumberPrefix,
      year,
      month,
      sequence: counter.value,
    });
  }
}
