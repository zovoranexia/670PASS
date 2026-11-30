import { Inject, Injectable, Logger } from '@nestjs/common';
import { isExpired } from '@670pass/i18n';
import { HYBRID_HEADERS, hybridPushPayloadSchema, type HybridPushPayload } from '@670pass/shared';
import { hmacSha256Hex } from '../common/crypto/aes-gcm.js';
import { JOB_DISPATCHER, type JobDispatcher } from '../jobs/job-dispatcher.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';

export type PushResult =
  | { ok: true; skipped?: false }
  | { ok: true; skipped: true; reason: string }
  | { ok: false; retry: boolean; reason: string };

type FetchLike = (url: string, init: RequestInit) => Promise<{ status: number }>;

/**
 * HYBRID_PUBLIC mode: one-way, outbound-only push of the *minimum* data a public verifier needs
 * (token, serial, name, department, status, expiry). Delivery runs as a retried background job so
 * a flaky internet link never blocks card operations.
 */
@Injectable()
export class HybridPublisher {
  private readonly logger = new Logger(HybridPublisher.name);
  /** Replaceable in tests. */
  fetchImpl: FetchLike = (url, init) => fetch(url, init);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    @Inject(JOB_DISPATCHER) private readonly dispatcher: JobDispatcher,
  ) {}

  private async enabled() {
    const s = await this.settings.getRow();
    return s.verificationMode === 'HYBRID_PUBLIC' &&
      s.hybridPublicEndpoint &&
      s.hybridApiKeyEncrypted
      ? s
      : null;
  }

  /** Call after any change to a card's validity (issue, revoke, expiry). No-op unless hybrid mode is on. */
  async cardsChanged(cardIds: string[]): Promise<void> {
    if (cardIds.length === 0 || !(await this.enabled())) return;
    for (const cardId of cardIds) {
      await this.dispatcher.enqueue(
        'hybrid-push',
        { cardId },
        { jobId: `hybrid-${cardId}-${Date.now()}`, attempts: 8 },
      );
    }
  }

  /** Re-publishes every card that ever reached circulation (after switching mode / endpoint). */
  async resyncAll(): Promise<number> {
    if (!(await this.enabled())) return 0;
    const cards = await this.prisma.idCard.findMany({
      where: { printedAt: { not: null }, status: { in: ['ISSUED', 'REVOKED', 'EXPIRED'] } },
      select: { id: true },
    });
    for (const card of cards) {
      await this.dispatcher.enqueue(
        'hybrid-push',
        { cardId: card.id },
        { jobId: `hybrid-resync-${card.id}-${Date.now()}`, attempts: 8 },
      );
    }
    return cards.length;
  }

  /** The only data that ever leaves the premises. Null for cards that are not in circulation. */
  async buildPayload(cardId: string, now: Date = new Date()): Promise<HybridPushPayload | null> {
    const card = await this.prisma.idCard.findUnique({
      where: { id: cardId },
      include: { person: { select: { fullName: true, department: { select: { name: true } } } } },
    });
    if (!card || !card.expiryDate) return null;
    const expiry = card.expiryDate.toISOString().slice(0, 10);
    let status: HybridPushPayload['status'];
    if (card.status === 'REVOKED') status = 'REVOKED';
    else if (card.status === 'EXPIRED') status = 'EXPIRED';
    else if (card.status === 'ISSUED') status = isExpired(expiry, now) ? 'EXPIRED' : 'VALID';
    else return null;
    return hybridPushPayloadSchema.parse({
      token: card.verificationToken,
      cardSerialNo: card.cardSerialNo,
      fullName: card.person.fullName,
      department: card.person.department.name,
      status,
      expiryDate: expiry,
    });
  }

  /** Delivers one card's current state. Retry semantics are returned, not thrown, for easy testing. */
  async push(cardId: string): Promise<PushResult> {
    const s = await this.enabled();
    if (!s) return { ok: true, skipped: true, reason: 'HYBRID_DISABLED' };
    const payload = await this.buildPayload(cardId);
    if (!payload) return { ok: true, skipped: true, reason: 'NOT_PUBLISHABLE' };

    const apiKey = await this.settings.getHybridApiKey();
    const body = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const url = `${s.hybridPublicEndpoint!.replace(/\/+$/, '')}/api/v1/cards`;
    try {
      const response = await this.fetchImpl(url, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          [HYBRID_HEADERS.API_KEY]: apiKey!,
          [HYBRID_HEADERS.TIMESTAMP]: timestamp,
          [HYBRID_HEADERS.SIGNATURE]: hmacSha256Hex(apiKey!, `${timestamp}.${body}`),
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status >= 200 && response.status < 300) return { ok: true };
      // Client errors (bad key, rejected payload) will not fix themselves; 408/429/5xx will.
      const retry = response.status === 408 || response.status === 429 || response.status >= 500;
      this.logger.warn(`Hybrid push for ${payload.cardSerialNo} answered ${response.status}`);
      return { ok: false, retry, reason: `HTTP_${response.status}` };
    } catch (error) {
      this.logger.warn(
        `Hybrid push for ${payload.cardSerialNo} failed: ${(error as Error).message}`,
      );
      return { ok: false, retry: true, reason: 'NETWORK' };
    }
  }
}
