import { Injectable } from '@nestjs/common';
import { assertCardTransition, PRINTABLE_CARD_STATUSES, type CardStatus } from '@670pass/shared';
import { AuditService } from '../audit/audit.service.js';
import { ConsumablesService } from '../consumables/consumables.service.js';
import { AppException } from '../common/errors/app-exception.js';
import type { RequestContext } from '../common/http/request-context.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface PrintActor {
  id: string;
  username: string;
}

/**
 * Domain side of printing: the state machine and the book-keeping that must happen when a card is
 * printed (RFID, audit, automatic consumable deduction). The Windows Print Agent bridge (Phase 5)
 * calls these methods when it receives PRINT_JOB_* acknowledgements.
 */
@Injectable()
export class CardPrintingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly consumables: ConsumablesService,
  ) {}

  private async card(id: string) {
    const card = await this.prisma.idCard.findUnique({
      where: { id },
      select: { id: true, status: true, cardSerialNo: true },
    });
    if (!card) throw AppException.notFound('CARD_NOT_FOUND', 'errors.cardNotFound');
    return card;
  }

  private invalid(from: CardStatus, to: CardStatus): never {
    throw new AppException(409, 'INVALID_TRANSITION', 'errors.invalidTransition', { from, to });
  }

  /** APPROVED → QUEUED_PRINT. Only approved cards can ever be printed. */
  async enqueue(cardIds: string[], actor: PrintActor, ctx: RequestContext | null): Promise<void> {
    for (const id of cardIds) {
      const card = await this.card(id);
      if (card.status !== 'APPROVED') {
        throw new AppException(409, 'ONLY_APPROVED_PRINTABLE', 'errors.onlyApprovedPrintable');
      }
    }
    await this.prisma.$transaction(async (tx) => {
      for (const id of cardIds) {
        const updated = await tx.idCard.updateMany({
          where: { id, status: 'APPROVED' },
          data: { status: 'QUEUED_PRINT' },
        });
        if (updated.count !== 1)
          throw new AppException(409, 'ONLY_APPROVED_PRINTABLE', 'errors.onlyApprovedPrintable');
        await this.audit.record(
          {
            action: 'CARD_QUEUED',
            entityType: 'IdCard',
            entityId: id,
            actor: { userId: actor.id, username: actor.username },
            ctx,
            before: { status: 'APPROVED' },
            after: { status: 'QUEUED_PRINT' },
          },
          tx,
        );
      }
    });
  }

  /** QUEUED_PRINT → PRINTING (the agent started the job). */
  async markPrinting(id: string): Promise<void> {
    const card = await this.card(id);
    if (card.status !== 'QUEUED_PRINT') this.invalid(card.status, 'PRINTING');
    assertCardTransition('QUEUED_PRINT', 'PRINTING');
    await this.prisma.idCard.update({ where: { id }, data: { status: 'PRINTING' } });
  }

  /**
   * PRINTING → PRINTED, recording who printed it and the chip UID, and deducting consumables in
   * the same transaction.
   */
  async completePrint(
    id: string,
    options: { rfidUid?: string | null; printJobId?: string | null; actor: PrintActor },
    ctx: RequestContext | null = null,
  ): Promise<void> {
    const card = await this.card(id);
    if (card.status !== 'PRINTING' && card.status !== 'QUEUED_PRINT')
      this.invalid(card.status, 'PRINTED');
    const touched = await this.prisma.$transaction(async (tx) => {
      await tx.idCard.update({
        where: { id },
        data: {
          status: 'PRINTED',
          printedAt: new Date(),
          printedById: options.actor.id,
          ...(options.rfidUid ? { rfidUid: options.rfidUid } : {}),
        },
      });
      const deducted = await this.consumables.deductForPrint(
        tx,
        1,
        options.printJobId ?? null,
        options.actor,
      );
      await this.audit.record(
        {
          action: 'CARD_PRINTED',
          entityType: 'IdCard',
          entityId: id,
          actor: { userId: options.actor.id, username: options.actor.username },
          ctx,
          before: { status: card.status },
          after: {
            status: 'PRINTED',
            serial: card.cardSerialNo,
            rfidUid: options.rfidUid ?? null,
            printJobId: options.printJobId ?? null,
          },
        },
        tx,
      );
      return deducted;
    });
    await this.consumables.alertForIds(touched);
  }

  /** PRINTING → QUEUED_PRINT for an automatic retry, or back to APPROVED when the job is abandoned. */
  async failPrint(
    id: string,
    options: { retry: boolean; reason: string; actor: PrintActor },
  ): Promise<void> {
    const card = await this.card(id);
    if (card.status !== 'PRINTING')
      this.invalid(card.status, options.retry ? 'QUEUED_PRINT' : 'APPROVED');
    const to: CardStatus = options.retry ? 'QUEUED_PRINT' : 'APPROVED';
    assertCardTransition('PRINTING', to);
    await this.prisma.$transaction(async (tx) => {
      await tx.idCard.update({ where: { id }, data: { status: to } });
      await this.audit.record(
        {
          action: 'CARD_QUEUED',
          entityType: 'IdCard',
          entityId: id,
          actor: { userId: options.actor.id, username: options.actor.username },
          before: { status: 'PRINTING' },
          after: { status: to, failure: options.reason },
        },
        tx,
      );
    });
  }

  /**
   * QUEUED_PRINT → APPROVED: the print job was cancelled, could not be rendered or never reached
   * the printer. Cards in any other state are left untouched (returns false).
   */
  async releaseQueued(id: string, reason: string, actor: PrintActor | null): Promise<boolean> {
    const card = await this.card(id);
    if (card.status !== 'QUEUED_PRINT') return false;
    assertCardTransition('QUEUED_PRINT', 'APPROVED');
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.idCard.updateMany({
        where: { id, status: 'QUEUED_PRINT' },
        data: { status: 'APPROVED' },
      });
      if (updated.count !== 1) return;
      await this.audit.record(
        {
          action: 'CARD_QUEUED',
          entityType: 'IdCard',
          entityId: id,
          actor: actor ? { userId: actor.id, username: actor.username } : { username: 'system' },
          before: { status: 'QUEUED_PRINT' },
          after: { status: 'APPROVED', reason },
        },
        tx,
      );
    });
    return true;
  }

  /** What the print operator may see: approved cards waiting for (or in) printing — oldest first. */
  queue() {
    return this.prisma.idCard.findMany({
      where: { status: { in: [...PRINTABLE_CARD_STATUSES] } },
      orderBy: { approvedAt: 'asc' },
      select: {
        id: true,
        cardSerialNo: true,
        status: true,
        approvedAt: true,
        person: { select: { fullName: true, department: { select: { id: true, name: true } } } },
        template: { select: { id: true, name: true } },
      },
    });
  }
}
