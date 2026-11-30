import { Injectable } from '@nestjs/common';
import { addDaysToIsoDate, addYearsToIsoDate, diffIsoDates, todayIsoDate } from '@670pass/i18n';
import {
  ACTIVE_CARD_STATUSES,
  assertCardTransition,
  canApproveCard,
  type CardApproveInput,
  type CardCreateInput,
  type CardListQuery,
  type CardRejectInput,
  type CardReprintInput,
  type CardRevokeInput,
  type CardStatus,
  type Paginated,
  type PersonCategory,
} from '@670pass/shared';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors/app-exception.js';
import type { RequestContext } from '../common/http/request-context.js';
import { Prisma } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { ImageService } from '../storage/image.service.js';
import { StorageService } from '../storage/storage.service.js';
import { TemplatesService } from '../templates/templates.service.js';
import { QrService, type QrContent } from '../verification/qr.service.js';
import { HybridPublisher } from '../verification/hybrid-publisher.service.js';
import { CardSerialService } from './card-serial.service.js';

export interface CardActor {
  id: string;
  username: string;
}

const cardInclude = {
  person: {
    select: {
      id: true,
      fullName: true,
      employeeOrMemberNo: true,
      category: true,
      status: true,
      photoObjectKey: true,
      department: { select: { id: true, name: true } },
    },
  },
  template: { select: { id: true, name: true, orientation: true } },
  createdBy: { select: { id: true, fullName: true } },
  approvedBy: { select: { id: true, fullName: true } },
  printedBy: { select: { id: true, fullName: true } },
  issuedBy: { select: { id: true, fullName: true } },
} satisfies Prisma.IdCardInclude;

type CardRow = Prisma.IdCardGetPayload<{ include: typeof cardInclude }>;

export interface CardDto {
  id: string;
  cardSerialNo: string;
  status: CardStatus;
  person: {
    id: string;
    fullName: string;
    employeeOrMemberNo: string;
    category: PersonCategory;
    department: { id: string; name: string };
  };
  template: { id: string; name: string; orientation: string };
  issueDate: string | null;
  expiryDate: string | null;
  reprintReason: string;
  previousCardId: string | null;
  rejectionReason: string | null;
  revocationReason: string | null;
  rfidUid: string | null;
  hasHandoverProof: boolean;
  createdBy: { id: string; fullName: string };
  approvedBy: { id: string; fullName: string } | null;
  printedBy: { id: string; fullName: string } | null;
  issuedBy: { id: string; fullName: string } | null;
  submittedAt: string | null;
  approvedAt: string | null;
  printedAt: string | null;
  issuedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

const dateOnly = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const asDate = (s: string) => new Date(`${s}T00:00:00.000Z`);

export function toCardDto(c: CardRow): CardDto {
  return {
    id: c.id,
    cardSerialNo: c.cardSerialNo,
    status: c.status,
    person: {
      id: c.person.id,
      fullName: c.person.fullName,
      employeeOrMemberNo: c.person.employeeOrMemberNo,
      category: c.person.category,
      department: c.person.department,
    },
    template: c.template,
    issueDate: dateOnly(c.issueDate),
    expiryDate: dateOnly(c.expiryDate),
    reprintReason: c.reprintReason,
    previousCardId: c.previousCardId,
    rejectionReason: c.rejectionReason,
    revocationReason: c.revocationReason,
    rfidUid: c.rfidUid,
    hasHandoverProof: Boolean(c.handoverProofKey),
    createdBy: c.createdBy,
    approvedBy: c.approvedBy,
    printedBy: c.printedBy,
    issuedBy: c.issuedBy,
    submittedAt: iso(c.submittedAt),
    approvedAt: iso(c.approvedAt),
    printedAt: iso(c.printedAt),
    issuedAt: iso(c.issuedAt),
    revokedAt: iso(c.revokedAt),
    createdAt: c.createdAt.toISOString(),
  };
}

/** Default validity of a new card when the requester gives no expiry date. */
export function defaultExpiry(
  category: PersonCategory,
  today: string,
  contractEnd: string | null,
): string {
  switch (category) {
    case 'PERMANENT_STAFF':
      return addYearsToIsoDate(today, 3);
    case 'CONTRACT': {
      const oneYear = addYearsToIsoDate(today, 1);
      return contractEnd && contractEnd < oneYear ? contractEnd : (contractEnd ?? oneYear);
    }
    case 'MEMBER':
      return addYearsToIsoDate(today, 2);
    case 'VIP':
      return addYearsToIsoDate(today, 1);
    case 'VISITOR':
      return addDaysToIsoDate(today, 1);
  }
}

@Injectable()
export class CardsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly templates: TemplatesService,
    private readonly serials: CardSerialService,
    private readonly hybrid: HybridPublisher,
    private readonly notifications: NotificationsService,
    private readonly storage: StorageService,
    private readonly images: ImageService,
    private readonly qr: QrService,
  ) {}

  // ───────────────────────── queries ─────────────────────────

  async getRow(
    id: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<CardRow> {
    const row = await db.idCard.findUnique({ where: { id }, include: cardInclude });
    if (!row) throw AppException.notFound('CARD_NOT_FOUND', 'errors.cardNotFound');
    return row;
  }

  /** `visibleStatuses` narrows what the caller may see (print operators only see printable cards). */
  async get(id: string, visibleStatuses?: readonly CardStatus[]): Promise<CardDto> {
    const row = await this.getRow(id);
    if (visibleStatuses && !visibleStatuses.includes(row.status)) {
      throw AppException.notFound('CARD_NOT_FOUND', 'errors.cardNotFound');
    }
    return toCardDto(row);
  }

  async list(
    query: CardListQuery,
    visibleStatuses?: readonly CardStatus[],
  ): Promise<Paginated<CardDto>> {
    const statusFilter: Prisma.IdCardWhereInput['status'] = visibleStatuses
      ? {
          in: query.status
            ? visibleStatuses.filter((s) => s === query.status)
            : [...visibleStatuses],
        }
      : query.status;
    const today = todayIsoDate();
    const where: Prisma.IdCardWhereInput = {
      ...(statusFilter ? { status: statusFilter } : {}),
      ...(query.personId ? { personId: query.personId } : {}),
      ...(query.templateId ? { templateId: query.templateId } : {}),
      ...(query.reprintReason ? { reprintReason: query.reprintReason } : {}),
      ...(query.departmentId ? { person: { departmentId: query.departmentId } } : {}),
      ...(query.expiresWithinDays !== undefined
        ? {
            status: { in: ['ISSUED', 'PRINTED'] },
            expiryDate: {
              gte: asDate(today),
              lte: asDate(addDaysToIsoDate(today, query.expiresWithinDays)),
            },
          }
        : {}),
      ...(query.search
        ? {
            OR: [
              { cardSerialNo: { contains: query.search, mode: 'insensitive' } },
              { person: { fullName: { contains: query.search, mode: 'insensitive' } } },
              { person: { employeeOrMemberNo: { contains: query.search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.idCard.findMany({
        where,
        include: cardInclude,
        orderBy: { createdAt: query.sortDir === 'asc' ? 'asc' : 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.idCard.count({ where }),
    ]);
    return { items: rows.map(toCardDto), total, page: query.page, pageSize: query.pageSize };
  }

  /** Chronological audit trail of one card (who did what, when). */
  async history(id: string) {
    await this.getRow(id);
    const rows = await this.prisma.auditLog.findMany({
      where: { entityType: 'IdCard', entityId: id },
      orderBy: { sequenceNo: 'asc' },
    });
    return rows.map((r) => ({
      sequenceNo: r.sequenceNo.toString(),
      action: r.action,
      actorUsername: r.actorUsername,
      at: r.createdAt.toISOString(),
      details: r.afterJson,
    }));
  }

  qrContent(id: string): Promise<QrContent> {
    return this.qr.contentForCard(id);
  }

  // ───────────────────────── helpers ─────────────────────────

  private fail(
    status: number,
    code: string,
    key: string,
    params?: Record<string, string | number>,
  ): never {
    throw new AppException(status, code, key, params);
  }

  private assertStatus(card: { status: CardStatus }, ...allowed: CardStatus[]) {
    if (!allowed.includes(card.status)) {
      this.fail(409, 'INVALID_TRANSITION', 'errors.invalidTransition', {
        from: card.status,
        to: allowed[0] ?? '',
      });
    }
  }

  private async notifyApprovers(card: CardRow, author: string, submittedAt: Date) {
    await this.notifications.notifyPermission('card:approve', {
      type: 'approval.pending',
      titleKey: 'notifications.approvalPending.title',
      bodyKey: 'notifications.approvalPending.body',
      params: { name: card.person.fullName, author },
      dedupeKey: `approval:${card.id}:${submittedAt.getTime()}`,
    });
  }

  // ───────────────────────── create / edit ─────────────────────────

  /** Creates a DRAFT card. A person may hold only one live card at a time (use reprint to replace). */
  async create(input: CardCreateInput, actor: CardActor, ctx: RequestContext): Promise<CardDto> {
    const [settings, person] = await Promise.all([
      this.settings.getRow(),
      this.prisma.person.findUnique({ where: { id: input.personId } }),
    ]);
    if (!person) throw AppException.notFound('PERSON_NOT_FOUND', 'errors.personNotFound');
    if (person.status !== 'ACTIVE') this.fail(422, 'PERSON_NOT_ACTIVE', 'errors.personInactive');

    const live = await this.prisma.idCard.findFirst({
      where: { personId: person.id, status: { in: [...ACTIVE_CARD_STATUSES] } },
      select: { cardSerialNo: true },
    });
    if (live)
      this.fail(409, 'ACTIVE_CARD_EXISTS', 'errors.activeCardExists', {
        serial: live.cardSerialNo,
      });

    const template = input.templateId
      ? await this.templates.getActiveRow(input.templateId)
      : await this.templates.resolveForCategory(person.category);

    const today = todayIsoDate(new Date(), settings.timezone);
    const expiry =
      input.expiryDate ??
      defaultExpiry(
        person.category,
        today,
        person.contractEndDate?.toISOString().slice(0, 10) ?? null,
      );
    if (expiry < today) this.fail(422, 'EXPIRY_IN_PAST', 'errors.cardExpiryInPast');

    const created = await this.prisma.$transaction(async (tx) => {
      const serial = await this.serials.next(tx, settings);
      const card = await tx.idCard.create({
        data: {
          cardSerialNo: serial,
          personId: person.id,
          templateId: template.id,
          expiryDate: asDate(expiry),
          createdById: actor.id,
        },
      });
      await this.audit.record(
        {
          action: 'CARD_CREATED',
          entityType: 'IdCard',
          entityId: card.id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          after: { serial, personId: person.id, templateId: template.id, expiryDate: expiry },
        },
        tx,
      );
      return this.getRow(card.id, tx);
    });
    return toCardDto(created);
  }

  /** Only a DRAFT can be edited. */
  async updateDraft(
    id: string,
    patch: { templateId?: string; expiryDate?: string },
    actor: CardActor,
    ctx: RequestContext,
  ): Promise<CardDto> {
    const card = await this.getRow(id);
    this.assertStatus(card, 'DRAFT');
    const settings = await this.settings.getRow();
    if (patch.templateId) await this.templates.getActiveRow(patch.templateId);
    if (patch.expiryDate && patch.expiryDate < todayIsoDate(new Date(), settings.timezone)) {
      this.fail(422, 'EXPIRY_IN_PAST', 'errors.cardExpiryInPast');
    }
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.idCard.update({
        where: { id },
        data: {
          ...(patch.templateId ? { templateId: patch.templateId } : {}),
          ...(patch.expiryDate ? { expiryDate: asDate(patch.expiryDate) } : {}),
        },
      });
      await this.audit.record(
        {
          action: 'CARD_CREATED',
          entityType: 'IdCard',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          before: { templateId: card.template.id, expiryDate: dateOnly(card.expiryDate) },
          after: { ...patch, edited: true },
        },
        tx,
      );
      return this.getRow(id, tx);
    });
    return toCardDto(row);
  }

  // ───────────────────────── maker-checker workflow ─────────────────────────

  async submit(id: string, actor: CardActor, ctx: RequestContext): Promise<CardDto> {
    const card = await this.getRow(id);
    this.assertStatus(card, 'DRAFT');
    assertCardTransition('DRAFT', 'PENDING_APPROVAL');
    if (card.person.status !== 'ACTIVE')
      this.fail(422, 'PERSON_NOT_ACTIVE', 'errors.personInactive');
    if (!card.person.photoObjectKey) this.fail(422, 'PHOTO_REQUIRED', 'errors.photoRequired');

    const submittedAt = new Date();
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.idCard.update({
        where: { id },
        data: { status: 'PENDING_APPROVAL', submittedAt, rejectionReason: null },
      });
      await this.audit.record(
        {
          action: 'CARD_SUBMITTED',
          entityType: 'IdCard',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          before: { status: 'DRAFT' },
          after: { status: 'PENDING_APPROVAL' },
        },
        tx,
      );
      return this.getRow(id, tx);
    });
    await this.notifyApprovers(row, actor.username, submittedAt);
    return toCardDto(row);
  }

  /**
   * Approves a card (moves it to the print queue). With `enforceStrictMakerChecker` the approver
   * must not be the person who created the card.
   */
  async approve(
    id: string,
    input: CardApproveInput,
    actor: CardActor,
    ctx: RequestContext,
  ): Promise<CardDto> {
    const [card, settings] = await Promise.all([this.getRow(id), this.settings.getRow()]);
    this.assertStatus(card, 'PENDING_APPROVAL');
    assertCardTransition('PENDING_APPROVAL', 'APPROVED');
    if (
      !canApproveCard({
        strictMakerChecker: settings.enforceStrictMakerChecker,
        createdById: card.createdBy.id,
        approverId: actor.id,
      })
    ) {
      this.fail(403, 'MAKER_CHECKER_VIOLATION', 'errors.makerCheckerViolation');
    }
    if (card.person.status !== 'ACTIVE')
      this.fail(422, 'PERSON_NOT_ACTIVE', 'errors.personInactive');
    const today = todayIsoDate(new Date(), settings.timezone);
    if (!card.expiryDate || dateOnly(card.expiryDate)! < today)
      this.fail(422, 'EXPIRY_IN_PAST', 'errors.cardExpiryInPast');

    const row = await this.prisma.$transaction(async (tx) => {
      await tx.idCard.update({
        where: { id },
        data: {
          status: 'APPROVED',
          approvedById: actor.id,
          approvedAt: new Date(),
          issueDate: asDate(today),
        },
      });
      await this.audit.record(
        {
          action: 'CARD_APPROVED',
          entityType: 'IdCard',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          before: { status: 'PENDING_APPROVAL' },
          after: { status: 'APPROVED', comment: input.comment ?? null, issueDate: today },
        },
        tx,
      );
      return this.getRow(id, tx);
    });
    return toCardDto(row);
  }

  /** Rejection needs a reason and returns the card to its author as a DRAFT. */
  async reject(
    id: string,
    input: CardRejectInput,
    actor: CardActor,
    ctx: RequestContext,
  ): Promise<CardDto> {
    const card = await this.getRow(id);
    this.assertStatus(card, 'PENDING_APPROVAL');
    assertCardTransition('PENDING_APPROVAL', 'REJECTED');
    assertCardTransition('REJECTED', 'DRAFT');
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.idCard.update({
        where: { id },
        data: { status: 'DRAFT', rejectionReason: input.reason },
      });
      await this.audit.record(
        {
          action: 'CARD_REJECTED',
          entityType: 'IdCard',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          before: { status: 'PENDING_APPROVAL' },
          after: { status: 'DRAFT', reason: input.reason },
        },
        tx,
      );
      return this.getRow(id, tx);
    });
    return toCardDto(row);
  }

  // ───────────────────────── revoke / reprint ─────────────────────────

  async revoke(
    id: string,
    input: CardRevokeInput,
    actor: CardActor,
    ctx: RequestContext,
  ): Promise<CardDto> {
    const card = await this.getRow(id);
    this.assertStatus(card, ...ACTIVE_CARD_STATUSES);
    const row = await this.prisma.$transaction(async (tx) => {
      await this.revokeInTx(
        tx,
        card.id,
        card.status,
        card.cardSerialNo,
        input.reason,
        actor,
        ctx,
        false,
      );
      return this.getRow(id, tx);
    });
    await this.hybrid.cardsChanged([id]);
    return toCardDto(row);
  }

  private async revokeInTx(
    tx: Prisma.TransactionClient,
    id: string,
    from: CardStatus,
    serial: string,
    reason: string,
    actor: CardActor,
    ctx: RequestContext | null,
    automatic: boolean,
  ) {
    assertCardTransition(from, 'REVOKED');
    await tx.idCard.update({
      where: { id },
      data: { status: 'REVOKED', revokedAt: new Date(), revocationReason: reason },
    });
    await this.audit.record(
      {
        action: 'CARD_REVOKED',
        entityType: 'IdCard',
        entityId: id,
        actor: { userId: actor.id, username: actor.username },
        ctx,
        before: { status: from },
        after: { status: 'REVOKED', reason, serial, automatic },
      },
      tx,
    );
  }

  /**
   * Replaces a card. The replacement is a new DRAFT with a NEW serial linked to the old one.
   * LOST / DAMAGED cards are revoked immediately (a lost card must stop working now); for the other
   * reasons the old card keeps working until the replacement is handed over, at which point it is
   * revoked automatically (see `issue`).
   */
  async reprint(input: CardReprintInput, actor: CardActor, ctx: RequestContext): Promise<CardDto> {
    const previous = await this.getRow(input.previousCardId);
    if (previous.status === 'DRAFT' || previous.status === 'PENDING_APPROVAL') {
      this.fail(409, 'PREVIOUS_CARD_INVALID', 'errors.previousCardInvalid');
    }
    if (
      await this.prisma.idCard.findUnique({
        where: { previousCardId: previous.id },
        select: { id: true },
      })
    ) {
      this.fail(409, 'PREVIOUS_CARD_INVALID', 'errors.previousCardInvalid');
    }
    const [settings, person] = await Promise.all([
      this.settings.getRow(),
      this.prisma.person.findUniqueOrThrow({ where: { id: previous.person.id } }),
    ]);
    if (person.status !== 'ACTIVE') this.fail(422, 'PERSON_NOT_ACTIVE', 'errors.personInactive');
    const otherLive = await this.prisma.idCard.findFirst({
      where: {
        personId: person.id,
        id: { not: previous.id },
        status: { in: [...ACTIVE_CARD_STATUSES] },
      },
      select: { cardSerialNo: true },
    });
    if (otherLive)
      this.fail(409, 'ACTIVE_CARD_EXISTS', 'errors.activeCardExists', {
        serial: otherLive.cardSerialNo,
      });

    const template = input.templateId
      ? await this.templates.getActiveRow(input.templateId)
      : await this.templates
          .getActiveRow(previous.template.id)
          .catch(() => this.templates.resolveForCategory(person.category));
    const today = todayIsoDate(new Date(), settings.timezone);
    const expiry = defaultExpiry(
      person.category,
      today,
      person.contractEndDate?.toISOString().slice(0, 10) ?? null,
    );
    const revokeNow =
      (input.reason === 'LOST' || input.reason === 'DAMAGED') &&
      ACTIVE_CARD_STATUSES.includes(previous.status as never);

    try {
      const row = await this.prisma.$transaction(async (tx) => {
        if (revokeNow) {
          await this.revokeInTx(
            tx,
            previous.id,
            previous.status,
            previous.cardSerialNo,
            `REPRINT_${input.reason}${input.note ? `: ${input.note}` : ''}`,
            actor,
            ctx,
            true,
          );
        }
        const serial = await this.serials.next(tx, settings);
        const card = await tx.idCard.create({
          data: {
            cardSerialNo: serial,
            personId: person.id,
            templateId: template.id,
            expiryDate: asDate(expiry),
            createdById: actor.id,
            previousCardId: previous.id,
            reprintReason: input.reason,
          },
        });
        await this.audit.record(
          {
            action: 'CARD_REPRINTED',
            entityType: 'IdCard',
            entityId: card.id,
            actor: { userId: actor.id, username: actor.username },
            ctx,
            after: {
              serial,
              previousCardId: previous.id,
              previousSerial: previous.cardSerialNo,
              reason: input.reason,
              note: input.note ?? null,
              previousRevokedNow: revokeNow,
            },
          },
          tx,
        );
        return this.getRow(card.id, tx);
      });
      if (revokeNow) await this.hybrid.cardsChanged([previous.id]);
      return toCardDto(row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        this.fail(409, 'PREVIOUS_CARD_INVALID', 'errors.previousCardInvalid');
      }
      throw error;
    }
  }

  // ───────────────────────── RFID & handover ─────────────────────────

  async recordRfid(
    id: string,
    rfidUid: string,
    actor: CardActor,
    ctx: RequestContext,
  ): Promise<CardDto> {
    const card = await this.getRow(id);
    this.assertStatus(card, 'PRINTING', 'PRINTED', 'ISSUED');
    const clash = await this.prisma.idCard.findFirst({
      where: { rfidUid, id: { not: id }, status: { in: [...ACTIVE_CARD_STATUSES] } },
      select: { cardSerialNo: true },
    });
    if (clash) this.fail(409, 'RFID_IN_USE', 'errors.rfidInUse', { serial: clash.cardSerialNo });
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.idCard.update({ where: { id }, data: { rfidUid } });
      await this.audit.record(
        {
          action: 'CARD_PRINTED',
          entityType: 'IdCard',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          after: { rfidUid, event: 'RFID_RECORDED' },
        },
        tx,
      );
      return this.getRow(id, tx);
    });
    return toCardDto(row);
  }

  /**
   * Hands the printed card to its holder (PRINTED → ISSUED). If this card replaces another, the
   * old card is revoked in the same transaction — so a person never holds two valid cards.
   */
  async issue(
    id: string,
    input: { note?: string | null; proof?: Buffer | null },
    actor: CardActor,
    ctx: RequestContext,
  ): Promise<CardDto> {
    const card = await this.getRow(id);
    this.assertStatus(card, 'PRINTED');
    assertCardTransition('PRINTED', 'ISSUED');
    let handoverProofKey: string | null = null;
    if (input.proof) {
      handoverProofKey = `handover/${id}.png`;
      await this.storage.put(handoverProofKey, await this.images.processAsset(input.proof, 1600));
    }
    const previous = card.previousCardId
      ? await this.prisma.idCard.findUnique({ where: { id: card.previousCardId } })
      : null;

    const revokedPrevious = await this.prisma.$transaction(async (tx) => {
      await tx.idCard.update({
        where: { id },
        data: {
          status: 'ISSUED',
          issuedAt: new Date(),
          issuedById: actor.id,
          ...(handoverProofKey ? { handoverProofKey } : {}),
        },
      });
      let revoked: string | null = null;
      if (previous && ACTIVE_CARD_STATUSES.includes(previous.status as never)) {
        await this.revokeInTx(
          tx,
          previous.id,
          previous.status,
          previous.cardSerialNo,
          `REPLACED_BY ${card.cardSerialNo}`,
          actor,
          ctx,
          true,
        );
        revoked = previous.id;
      }
      await this.audit.record(
        {
          action: 'CARD_ISSUED',
          entityType: 'IdCard',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          before: { status: 'PRINTED' },
          after: {
            status: 'ISSUED',
            note: input.note ?? null,
            handoverProof: Boolean(handoverProofKey),
            replaced: previous?.cardSerialNo ?? null,
          },
        },
        tx,
      );
      return revoked;
    });
    await this.hybrid.cardsChanged([id, ...(revokedPrevious ? [revokedPrevious] : [])]);
    return toCardDto(await this.getRow(id));
  }

  async getHandoverProof(id: string) {
    const card = await this.prisma.idCard.findUnique({
      where: { id },
      select: { handoverProofKey: true },
    });
    if (!card?.handoverProofKey) throw AppException.notFound('PROOF_NOT_FOUND', 'errors.notFound');
    const asset = await this.storage.get(card.handoverProofKey);
    if (!asset) throw AppException.notFound('PROOF_NOT_FOUND', 'errors.notFound');
    return asset;
  }

  // ───────────────────────── digital ID ─────────────────────────

  /** Mobile-friendly digital pass. Only for cards in circulation. */
  async digitalId(id: string) {
    const card = await this.getRow(id);
    if (card.status !== 'ISSUED' && card.status !== 'PRINTED') {
      this.fail(409, 'EID_NOT_AVAILABLE', 'errors.eidNotAvailable');
    }
    const [org, qr] = await Promise.all([this.settings.get(), this.qr.contentForCard(id)]);
    const person = await this.prisma.person.findUniqueOrThrow({ where: { id: card.person.id } });
    return {
      organisation: {
        name: org.orgName,
        shortName: org.orgShortName,
        primaryColor: org.primaryColor,
        secondaryColor: org.secondaryColor,
        logoUrl: org.logoUrl,
      },
      card: {
        id: card.id,
        serial: card.cardSerialNo,
        status: card.status,
        issueDate: dateOnly(card.issueDate),
        expiryDate: dateOnly(card.expiryDate),
      },
      holder: {
        fullName: card.person.fullName,
        titleOrRank: person.titleOrRank,
        department: card.person.department.name,
        category: card.person.category,
        employeeOrMemberNo: card.person.employeeOrMemberNo,
        photoPath: `/api/v1/persons/${card.person.id}/photo`,
      },
      qr,
      daysUntilExpiry: card.expiryDate
        ? diffIsoDates(todayIsoDate(new Date(), org.timezone), dateOnly(card.expiryDate)!)
        : null,
    };
  }

  // ───────────────────────── automatic expiry ─────────────────────────

  /** Marks circulating cards whose expiry date has passed as EXPIRED. Returns their ids. */
  async expireDueCards(now: Date = new Date()): Promise<string[]> {
    const settings = await this.settings.getRow();
    const today = todayIsoDate(now, settings.timezone);
    const due = await this.prisma.idCard.findMany({
      where: { status: { in: ['ISSUED', 'PRINTED'] }, expiryDate: { lt: asDate(today) } },
      select: { id: true, status: true, cardSerialNo: true, expiryDate: true },
    });
    const ids: string[] = [];
    for (const card of due) {
      await this.prisma.$transaction(async (tx) => {
        const updated = await tx.idCard.updateMany({
          where: { id: card.id, status: card.status },
          data: { status: 'EXPIRED' },
        });
        if (updated.count !== 1) return;
        ids.push(card.id);
        await this.audit.record(
          {
            action: 'CARD_EXPIRED',
            entityType: 'IdCard',
            entityId: card.id,
            actor: { userId: null, username: 'system:expiry-job' },
            before: { status: card.status },
            after: {
              status: 'EXPIRED',
              expiryDate: dateOnly(card.expiryDate),
              serial: card.cardSerialNo,
            },
          },
          tx,
        );
      });
    }
    await this.hybrid.cardsChanged(ids);
    return ids;
  }
}
