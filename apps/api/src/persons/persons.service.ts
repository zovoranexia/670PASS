import { Injectable } from '@nestjs/common';
import {
  ACTIVE_CARD_STATUSES,
  isRevocationTriggerStatus,
  type BloodType,
  type Paginated,
  type PersonCategory,
  type PersonCreateInput,
  type PersonListQuery,
  type PersonStatus,
  type PersonStatusChangeInput,
  type PersonUpdateInput,
  type SyncSource,
} from '@670pass/shared';
import { AuditService } from '../audit/audit.service.js';
import { CardRevocationService } from '../cards/card-revocation.service.js';
import { CryptoContext, CryptoService } from '../common/crypto/crypto.service.js';
import { AppException } from '../common/errors/app-exception.js';
import type { RequestContext } from '../common/http/request-context.js';
import { Prisma } from '../generated/prisma/client.js';
import { LicenseService } from '../licensing/license.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ImageService } from '../storage/image.service.js';
import { StorageService } from '../storage/storage.service.js';
import { HybridPublisher } from '../verification/hybrid-publisher.service.js';

export interface PersonActor {
  /** null for machine actors (API key, LDAP schedule, daily job) */
  id: string | null;
  username: string;
}

const dateOnly = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null);
const asDate = (iso: string | null | undefined): Date | null =>
  iso ? new Date(`${iso}T00:00:00.000Z`) : null;

const personInclude = {
  department: { select: { id: true, code: true, name: true } },
  cards: {
    where: { status: { in: [...ACTIVE_CARD_STATUSES] } },
    orderBy: { createdAt: 'desc' },
    take: 1,
    select: { id: true, cardSerialNo: true, status: true, expiryDate: true },
  },
} satisfies Prisma.PersonInclude;

type PersonRow = Prisma.PersonGetPayload<{ include: typeof personInclude }>;

export interface PersonDto {
  id: string;
  externalId: string | null;
  employeeOrMemberNo: string;
  fullName: string;
  titleOrRank: string | null;
  department: { id: string; code: string; name: string };
  category: PersonCategory;
  status: PersonStatus;
  email: string | null;
  phone: string | null;
  bloodType: string | null;
  emergencyContact: string | null;
  joinDate: string | null;
  contractEndDate: string | null;
  hasPhoto: boolean;
  hasSignature: boolean;
  hasNationalId: boolean;
  /** Only present for callers holding `person:read_sensitive` */
  nationalIdNo?: string | null;
  metadata: unknown;
  syncSource: SyncSource;
  activeCard: {
    id: string;
    cardSerialNo: string;
    status: string;
    expiryDate: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface PersonSyncRow {
  externalId?: string | null;
  employeeOrMemberNo: string;
  fullName: string;
  titleOrRank?: string | null;
  departmentId: string;
  category: PersonCategory;
  email?: string | null;
  phone?: string | null;
  nationalIdNo?: string | null;
  bloodType?: BloodType | null;
  emergencyContact?: string | null;
  joinDate?: string | null;
  contractEndDate?: string | null;
  status?: PersonStatus;
  metadata?: Record<string, unknown>;
}

export type UpsertAction = 'CREATED' | 'UPDATED' | 'UNCHANGED' | 'SKIPPED';

export interface UpsertOutcome {
  action: UpsertAction;
  personId: string | null;
  statusChanged?: { from: PersonStatus; to: PersonStatus };
  revokedCardIds: string[];
}

/** Remaining new active profiles a bulk run may create (from the licence). */
export interface LicenseBudget {
  remaining: number;
}

const SORTABLE = new Set([
  'fullName',
  'employeeOrMemberNo',
  'createdAt',
  'updatedAt',
  'status',
  'category',
]);

@Injectable()
export class PersonsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
    private readonly license: LicenseService,
    private readonly revocation: CardRevocationService,
    private readonly hybrid: HybridPublisher,
    private readonly storage: StorageService,
    private readonly images: ImageService,
  ) {}

  // ───────────────────────── mapping ─────────────────────────

  private toDto(row: PersonRow, includeSensitive: boolean): PersonDto {
    const card = row.cards[0];
    return {
      id: row.id,
      externalId: row.externalId,
      employeeOrMemberNo: row.employeeOrMemberNo,
      fullName: row.fullName,
      titleOrRank: row.titleOrRank,
      department: row.department,
      category: row.category,
      status: row.status,
      email: row.email,
      phone: row.phone,
      bloodType: row.bloodType,
      emergencyContact: row.emergencyContact,
      joinDate: dateOnly(row.joinDate),
      contractEndDate: dateOnly(row.contractEndDate),
      hasPhoto: Boolean(row.photoObjectKey),
      hasSignature: Boolean(row.signatureObjectKey),
      hasNationalId: Boolean(row.nationalIdNoEncrypted),
      ...(includeSensitive
        ? {
            nationalIdNo: row.nationalIdNoEncrypted
              ? this.crypto.decrypt(row.nationalIdNoEncrypted, CryptoContext.personNationalId)
              : null,
          }
        : {}),
      metadata: row.metadataJson,
      syncSource: row.syncSource,
      activeCard: card
        ? {
            id: card.id,
            cardSerialNo: card.cardSerialNo,
            status: card.status,
            expiryDate: dateOnly(card.expiryDate),
          }
        : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /** Audit snapshots never contain the national ID — only whether one is set. */
  private snapshot(row: PersonRow) {
    const { nationalIdNo: _omit, ...rest } = this.toDto(row, false);
    return rest;
  }

  // ───────────────────────── queries ─────────────────────────

  async list(query: PersonListQuery): Promise<Paginated<PersonDto>> {
    const where: Prisma.PersonWhereInput = {
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.syncSource ? { syncSource: query.syncSource } : {}),
      ...(query.search
        ? {
            OR: [
              { fullName: { contains: query.search, mode: 'insensitive' } },
              { employeeOrMemberNo: { contains: query.search, mode: 'insensitive' } },
              { email: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const sortBy = query.sortBy && SORTABLE.has(query.sortBy) ? query.sortBy : 'fullName';
    const [rows, total] = await Promise.all([
      this.prisma.person.findMany({
        where,
        include: personInclude,
        orderBy: { [sortBy]: query.sortDir },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.person.count({ where }),
    ]);
    return {
      items: rows.map((r) => this.toDto(r, false)),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async getRow(
    id: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<PersonRow> {
    const row = await db.person.findUnique({ where: { id }, include: personInclude });
    if (!row) throw AppException.notFound('PERSON_NOT_FOUND', 'errors.personNotFound');
    return row;
  }

  async get(id: string, includeSensitive: boolean): Promise<PersonDto> {
    return this.toDto(await this.getRow(id), includeSensitive);
  }

  // ───────────────────────── create / update ─────────────────────────

  private async assertDepartment(
    departmentId: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    if (!(await db.department.findUnique({ where: { id: departmentId }, select: { id: true } }))) {
      throw AppException.unprocessable('DEPARTMENT_NOT_FOUND', 'errors.notFound');
    }
  }

  private mapUnique(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const target = JSON.stringify(error.meta ?? {});
      if (target.includes('nationalIdNoHash')) {
        throw AppException.conflict('DUPLICATE_NATIONAL_ID', 'errors.duplicateNationalId');
      }
      if (target.includes('externalId'))
        throw AppException.conflict('DUPLICATE_EXTERNAL_ID', 'errors.conflict');
      throw AppException.conflict('DUPLICATE_EMPLOYEE_NO', 'errors.duplicateEmployeeNo');
    }
    throw error;
  }

  private nationalIdFields(nationalIdNo: string | null | undefined) {
    if (nationalIdNo === undefined) return {};
    if (nationalIdNo === null || nationalIdNo === '') {
      return { nationalIdNoEncrypted: null, nationalIdNoHash: null };
    }
    return {
      nationalIdNoEncrypted: this.crypto.encrypt(nationalIdNo, CryptoContext.personNationalId),
      nationalIdNoHash: this.crypto.blindIndex(nationalIdNo, CryptoContext.personNationalId),
    };
  }

  async create(
    input: PersonCreateInput,
    source: SyncSource,
    actor: PersonActor,
    ctx: RequestContext | null,
  ): Promise<PersonDto> {
    await this.assertDepartment(input.departmentId);
    await this.license.assertCanActivateProfiles(1);
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const created = await tx.person.create({
          data: {
            externalId: input.externalId ?? null,
            employeeOrMemberNo: input.employeeOrMemberNo,
            fullName: input.fullName,
            titleOrRank: input.titleOrRank ?? null,
            departmentId: input.departmentId,
            category: input.category,
            email: input.email ?? null,
            phone: input.phone ?? null,
            bloodType: input.bloodType ?? null,
            emergencyContact: input.emergencyContact ?? null,
            joinDate: asDate(input.joinDate),
            contractEndDate: asDate(input.contractEndDate),
            metadataJson: (input.metadata ?? Prisma.DbNull) as Prisma.InputJsonValue,
            syncSource: source,
            ...this.nationalIdFields(input.nationalIdNo),
          },
        });
        const row = await this.getRow(created.id, tx);
        await this.audit.record(
          {
            action: 'PERSON_CREATED',
            entityType: 'Person',
            entityId: created.id,
            actor: { userId: actor.id, username: actor.username },
            ctx,
            after: { ...this.snapshot(row), source },
          },
          tx,
        );
        return row;
      });
      return this.toDto(row, false);
    } catch (error) {
      this.mapUnique(error);
    }
  }

  async update(
    id: string,
    patch: PersonUpdateInput,
    actor: PersonActor,
    ctx: RequestContext | null,
  ): Promise<PersonDto> {
    const before = await this.getRow(id);
    if (patch.departmentId) await this.assertDepartment(patch.departmentId);
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        await tx.person.update({
          where: { id },
          data: {
            ...(patch.externalId !== undefined ? { externalId: patch.externalId } : {}),
            ...(patch.employeeOrMemberNo ? { employeeOrMemberNo: patch.employeeOrMemberNo } : {}),
            ...(patch.fullName ? { fullName: patch.fullName } : {}),
            ...(patch.titleOrRank !== undefined ? { titleOrRank: patch.titleOrRank } : {}),
            ...(patch.departmentId ? { departmentId: patch.departmentId } : {}),
            ...(patch.category ? { category: patch.category } : {}),
            ...(patch.email !== undefined ? { email: patch.email } : {}),
            ...(patch.phone !== undefined ? { phone: patch.phone } : {}),
            ...(patch.bloodType !== undefined ? { bloodType: patch.bloodType } : {}),
            ...(patch.emergencyContact !== undefined
              ? { emergencyContact: patch.emergencyContact }
              : {}),
            ...(patch.joinDate !== undefined ? { joinDate: asDate(patch.joinDate) } : {}),
            ...(patch.contractEndDate !== undefined
              ? { contractEndDate: asDate(patch.contractEndDate) }
              : {}),
            ...(patch.metadata !== undefined
              ? { metadataJson: patch.metadata as Prisma.InputJsonValue }
              : {}),
            ...this.nationalIdFields(patch.nationalIdNo),
          },
        });
        const row = await this.getRow(id, tx);
        await this.audit.record(
          {
            action: 'PERSON_UPDATED',
            entityType: 'Person',
            entityId: id,
            actor: { userId: actor.id, username: actor.username },
            ctx,
            before: this.snapshot(before),
            after: {
              ...this.snapshot(row),
              ...(patch.nationalIdNo !== undefined ? { nationalIdChanged: true } : {}),
            },
          },
          tx,
        );
        return row;
      });
      return this.toDto(row, false);
    } catch (error) {
      this.mapUnique(error);
    }
  }

  // ───────────────────────── status & auto-revocation ─────────────────────────

  /**
   * Changes status. Moving to SUSPENDED / RESIGNED / RETIRED / EXPIRED revokes all of the person's
   * active cards in the SAME transaction, writes the audit trail, and then pushes the revocations
   * to the public verifier (when hybrid mode is on).
   */
  async changeStatus(
    id: string,
    input: PersonStatusChangeInput,
    actor: PersonActor,
    ctx: RequestContext | null,
    source: SyncSource = 'MANUAL',
  ): Promise<{ person: PersonDto; revokedCardIds: string[] }> {
    const before = await this.getRow(id);
    if (before.status !== 'ACTIVE' && input.status === 'ACTIVE')
      await this.license.assertCanActivateProfiles(1);

    const { row, revokedCardIds } = await this.prisma.$transaction((tx) =>
      this.applyStatus(tx, before, input.status, input.reason ?? null, actor, ctx, source),
    );
    await this.hybrid.cardsChanged(revokedCardIds);
    return { person: this.toDto(row, false), revokedCardIds };
  }

  private async applyStatus(
    tx: Prisma.TransactionClient,
    before: PersonRow,
    status: PersonStatus,
    reason: string | null,
    actor: PersonActor,
    ctx: RequestContext | null,
    source: SyncSource,
  ) {
    if (before.status === status) return { row: before, revokedCardIds: [] as string[] };
    await tx.person.update({ where: { id: before.id }, data: { status } });
    const revokedCardIds = isRevocationTriggerStatus(status)
      ? await this.revocation.revokeActiveCardsForPerson(
          tx,
          before.id,
          `PERSON_${status}${reason ? `: ${reason}` : ''}`,
          actor,
          ctx,
        )
      : [];
    const row = await this.getRow(before.id, tx);
    await this.audit.record(
      {
        action: 'PERSON_STATUS_CHANGED',
        entityType: 'Person',
        entityId: before.id,
        actor: { userId: actor.id, username: actor.username },
        ctx,
        before: { status: before.status },
        after: { status, reason, source, revokedCards: revokedCardIds.length },
      },
      tx,
    );
    return { row, revokedCardIds };
  }

  // ───────────────────────── delete ─────────────────────────

  async remove(id: string, actor: PersonActor, ctx: RequestContext | null): Promise<void> {
    const row = await this.getRow(id);
    const cards = await this.prisma.idCard.count({ where: { personId: id } });
    if (cards > 0) throw AppException.conflict('PERSON_HAS_CARDS', 'errors.personHasCards');
    await this.prisma.$transaction(async (tx) => {
      await tx.person.delete({ where: { id } });
      await this.audit.record(
        {
          action: 'PERSON_UPDATED',
          entityType: 'Person',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          before: this.snapshot(row),
          after: { deleted: true },
        },
        tx,
      );
    });
    await Promise.all(
      [row.photoObjectKey, row.signatureObjectKey, row.photoObjectKey ? this.thumbKey(id) : null]
        .filter((k): k is string => Boolean(k))
        .map((k) => this.storage.delete(k)),
    );
  }

  // ───────────────────────── media ─────────────────────────

  private photoKey = (id: string) => `persons/${id}/photo.jpg`;
  private thumbKey = (id: string) => `persons/${id}/photo-thumb.jpg`;
  private signatureKey = (id: string) => `persons/${id}/signature.png`;

  /** Normalises the upload (3:4 JPEG, metadata stripped), encrypts and stores it. */
  async setPhoto(
    id: string,
    file: Buffer,
    actor: PersonActor,
    ctx: RequestContext | null,
  ): Promise<void> {
    await this.getRow(id);
    const { full, thumbnail } = await this.images.processPortrait(file);
    await this.storage.put(this.photoKey(id), full);
    await this.storage.put(this.thumbKey(id), thumbnail);
    await this.markMedia(id, { photoObjectKey: this.photoKey(id) }, 'photo', actor, ctx);
  }

  async setSignature(
    id: string,
    file: Buffer,
    actor: PersonActor,
    ctx: RequestContext | null,
  ): Promise<void> {
    await this.getRow(id);
    await this.storage.put(this.signatureKey(id), await this.images.processSignature(file));
    await this.markMedia(
      id,
      { signatureObjectKey: this.signatureKey(id) },
      'signature',
      actor,
      ctx,
    );
  }

  private async markMedia(
    id: string,
    data: Prisma.PersonUpdateInput,
    kind: string,
    actor: PersonActor,
    ctx: RequestContext | null,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await tx.person.update({ where: { id }, data });
      await this.audit.record(
        {
          action: 'PERSON_MEDIA_UPDATED',
          entityType: 'Person',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          after: { kind },
        },
        tx,
      );
    });
  }

  async getPhoto(id: string, variant: 'full' | 'thumb') {
    const row = await this.getRow(id);
    if (!row.photoObjectKey) throw AppException.notFound('PHOTO_NOT_FOUND', 'errors.notFound');
    const asset = await this.storage.get(
      variant === 'thumb' ? this.thumbKey(id) : this.photoKey(id),
    );
    if (!asset) throw AppException.notFound('PHOTO_NOT_FOUND', 'errors.notFound');
    return asset;
  }

  async getSignature(id: string) {
    const row = await this.getRow(id);
    if (!row.signatureObjectKey)
      throw AppException.notFound('SIGNATURE_NOT_FOUND', 'errors.notFound');
    const asset = await this.storage.get(this.signatureKey(id));
    if (!asset) throw AppException.notFound('SIGNATURE_NOT_FOUND', 'errors.notFound');
    return asset;
  }

  // ───────────────────────── synchronisation (CSV / LDAP / webhook) ─────────────────────────

  private consumeLicense(budget: LicenseBudget | undefined): Promise<void> | void {
    if (!budget) return this.license.assertCanActivateProfiles(1);
    if (budget.remaining <= 0) {
      throw new AppException(403, 'LICENSE_LIMIT', 'errors.licenseLimit');
    }
    budget.remaining -= 1;
  }

  private async findExisting(row: PersonSyncRow) {
    if (row.externalId) {
      const byExternal = await this.prisma.person.findUnique({
        where: { externalId: row.externalId },
      });
      if (byExternal) return byExternal;
    }
    return this.prisma.person.findUnique({ where: { employeeOrMemberNo: row.employeeOrMemberNo } });
  }

  /**
   * Single entry point for every automated source. Creates or updates one person atomically
   * (including the audit entry and — for status changes — card revocation).
   */
  async upsertFromSource(
    row: PersonSyncRow,
    source: SyncSource,
    actor: PersonActor,
    ctx: RequestContext | null,
    options: { updateExisting?: boolean; budget?: LicenseBudget } = {},
  ): Promise<UpsertOutcome> {
    const existing = await this.findExisting(row);

    if (!existing) {
      const status = row.status ?? 'ACTIVE';
      if (status === 'ACTIVE') await this.consumeLicense(options.budget);
      try {
        const created = await this.prisma.$transaction(async (tx) => {
          const person = await tx.person.create({
            data: {
              externalId: row.externalId ?? null,
              employeeOrMemberNo: row.employeeOrMemberNo,
              fullName: row.fullName,
              titleOrRank: row.titleOrRank ?? null,
              departmentId: row.departmentId,
              category: row.category,
              email: row.email ?? null,
              phone: row.phone ?? null,
              bloodType: row.bloodType ?? null,
              emergencyContact: row.emergencyContact ?? null,
              joinDate: asDate(row.joinDate),
              contractEndDate: asDate(row.contractEndDate),
              status,
              metadataJson: (row.metadata ?? Prisma.DbNull) as Prisma.InputJsonValue,
              syncSource: source,
              ...this.nationalIdFields(row.nationalIdNo),
            },
          });
          await this.audit.record(
            {
              action: 'PERSON_CREATED',
              entityType: 'Person',
              entityId: person.id,
              actor: { userId: actor.id, username: actor.username },
              ctx,
              after: {
                employeeOrMemberNo: row.employeeOrMemberNo,
                fullName: row.fullName,
                status,
                source,
              },
            },
            tx,
          );
          return person;
        });
        return { action: 'CREATED', personId: created.id, revokedCardIds: [] };
      } catch (error) {
        if (options.budget) options.budget.remaining += 1; // the slot was not used
        this.mapUnique(error);
      }
    }

    if (options.updateExisting === false) {
      return { action: 'SKIPPED', personId: existing.id, revokedCardIds: [] };
    }

    const current = await this.getRow(existing.id);
    const targetStatus = row.status ?? current.status;
    const changed: string[] = [];
    const data: Prisma.PersonUncheckedUpdateInput = {};
    const set = <K extends keyof Prisma.PersonUncheckedUpdateInput>(
      key: K,
      from: unknown,
      to: unknown,
      value: Prisma.PersonUncheckedUpdateInput[K],
    ) => {
      if (to !== undefined && from !== to) {
        data[key] = value;
        changed.push(String(key));
      }
    };
    set('fullName', current.fullName, row.fullName, row.fullName);
    set('titleOrRank', current.titleOrRank, row.titleOrRank, row.titleOrRank ?? null);
    set('departmentId', current.departmentId, row.departmentId, row.departmentId);
    set('category', current.category, row.category, row.category);
    set('email', current.email, row.email, row.email ?? null);
    set('phone', current.phone, row.phone, row.phone ?? null);
    set('bloodType', current.bloodType, row.bloodType, row.bloodType ?? null);
    set(
      'emergencyContact',
      current.emergencyContact,
      row.emergencyContact,
      row.emergencyContact ?? null,
    );
    set('joinDate', dateOnly(current.joinDate), row.joinDate, asDate(row.joinDate));
    set(
      'contractEndDate',
      dateOnly(current.contractEndDate),
      row.contractEndDate,
      asDate(row.contractEndDate),
    );
    if (row.externalId && current.externalId !== row.externalId) {
      data.externalId = row.externalId;
      changed.push('externalId');
    }
    if (
      current.employeeOrMemberNo !== row.employeeOrMemberNo &&
      row.externalId &&
      current.externalId === row.externalId
    ) {
      data.employeeOrMemberNo = row.employeeOrMemberNo; // HR renumbered the person
      changed.push('employeeOrMemberNo');
    }
    if (row.nationalIdNo !== undefined) {
      const fields = this.nationalIdFields(row.nationalIdNo);
      const sameHash =
        'nationalIdNoHash' in fields &&
        fields.nationalIdNoHash === (await this.currentHash(current.id));
      if (!sameHash) {
        Object.assign(data, fields);
        changed.push('nationalIdNo');
      }
    }
    const statusChanges = targetStatus !== current.status;
    if (statusChanges && current.status !== 'ACTIVE' && targetStatus === 'ACTIVE') {
      await this.consumeLicense(options.budget);
    }
    if (changed.length === 0 && !statusChanges) {
      return { action: 'UNCHANGED', personId: current.id, revokedCardIds: [] };
    }

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        if (changed.length > 0) {
          await tx.person.update({
            where: { id: current.id },
            data: { ...data, syncSource: source },
          });
          await this.audit.record(
            {
              action: 'PERSON_UPDATED',
              entityType: 'Person',
              entityId: current.id,
              actor: { userId: actor.id, username: actor.username },
              ctx,
              after: { changedFields: changed, source },
            },
            tx,
          );
        }
        const refreshed = await this.getRow(current.id, tx);
        return statusChanges
          ? this.applyStatus(tx, refreshed, targetStatus, null, actor, ctx, source)
          : { row: refreshed, revokedCardIds: [] as string[] };
      });
      await this.hybrid.cardsChanged(result.revokedCardIds);
      return {
        action: 'UPDATED',
        personId: current.id,
        ...(statusChanges ? { statusChanged: { from: current.status, to: targetStatus } } : {}),
        revokedCardIds: result.revokedCardIds,
      };
    } catch (error) {
      this.mapUnique(error);
    }
  }

  private async currentHash(personId: string): Promise<string | null> {
    return (
      (
        await this.prisma.person.findUnique({
          where: { id: personId },
          select: { nationalIdNoHash: true },
        })
      )?.nationalIdNoHash ?? null
    );
  }

  /** Applies the same status transition to a person identified by external id or number. */
  async changeStatusByIdentifier(
    identifier: { externalId?: string; employeeOrMemberNo?: string },
    status: PersonStatus,
    reason: string | null,
    source: SyncSource,
    actor: PersonActor,
    ctx: RequestContext | null,
  ) {
    const person = identifier.externalId
      ? await this.prisma.person.findUnique({ where: { externalId: identifier.externalId } })
      : identifier.employeeOrMemberNo
        ? await this.prisma.person.findUnique({
            where: { employeeOrMemberNo: identifier.employeeOrMemberNo },
          })
        : null;
    if (!person) throw AppException.notFound('PERSON_NOT_FOUND', 'errors.personNotFound');
    return this.changeStatus(person.id, { status, reason }, actor, ctx, source);
  }
}
