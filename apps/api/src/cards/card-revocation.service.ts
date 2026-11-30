import { Injectable } from '@nestjs/common';
import { ACTIVE_CARD_STATUSES } from '@670pass/shared';
import { AuditService } from '../audit/audit.service.js';
import type { RequestContext } from '../common/http/request-context.js';
import type { Prisma } from '../generated/prisma/client.js';

export interface RevocationActor {
  id: string | null;
  username: string;
}

/**
 * Revokes cards inside the caller's transaction (so a person's status change and the revocation of
 * their cards commit — or fail — together). The caller pushes hybrid-verifier updates AFTER commit.
 */
@Injectable()
export class CardRevocationService {
  constructor(private readonly audit: AuditService) {}

  /** Revokes every non-terminal card of the person. Returns the ids that were revoked. */
  async revokeActiveCardsForPerson(
    tx: Prisma.TransactionClient,
    personId: string,
    reason: string,
    actor: RevocationActor,
    ctx?: RequestContext | null,
  ): Promise<string[]> {
    const cards = await tx.idCard.findMany({
      where: { personId, status: { in: [...ACTIVE_CARD_STATUSES] } },
      select: { id: true, cardSerialNo: true, status: true },
    });
    const now = new Date();
    for (const card of cards) {
      await tx.idCard.update({
        where: { id: card.id },
        data: { status: 'REVOKED', revokedAt: now, revocationReason: reason },
      });
      await this.audit.record(
        {
          action: 'CARD_REVOKED',
          entityType: 'IdCard',
          entityId: card.id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          before: { status: card.status },
          after: { status: 'REVOKED', reason, serial: card.cardSerialNo, automatic: true },
        },
        tx,
      );
    }
    return cards.map((c) => c.id);
  }
}
