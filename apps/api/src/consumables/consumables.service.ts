import { Injectable } from '@nestjs/common';
import { todayIsoDate } from '@670pass/i18n';
import type {
  ConsumableCreateInput,
  ConsumableUpdateInput,
  Paginated,
  StockAdjustInput,
  StockInInput,
} from '@670pass/shared';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors/app-exception.js';
import type { RequestContext } from '../common/http/request-context.js';
import { Prisma } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

type Actor = { id: string | null; username: string };
type StockRow = Awaited<ReturnType<PrismaService['consumableStock']['findUniqueOrThrow']>>;

export interface ConsumableDto {
  id: string;
  type: string;
  name: string;
  sku: string | null;
  quantity: number;
  lowStockThreshold: number;
  consumptionPerCard: number;
  unitCostUsd: number | null;
  isActive: boolean;
  isLow: boolean;
}

/** An item is "low" once it reaches its threshold (a threshold of 0 disables the alert). */
export const isLowStock = (s: { quantity: number; lowStockThreshold: number }) =>
  s.lowStockThreshold > 0 && s.quantity <= s.lowStockThreshold;

const toDto = (s: StockRow): ConsumableDto => ({
  id: s.id,
  type: s.type,
  name: s.name,
  sku: s.sku,
  quantity: s.quantity,
  lowStockThreshold: s.lowStockThreshold,
  consumptionPerCard: s.consumptionPerCard,
  unitCostUsd: s.unitCostUsd === null ? null : Number(s.unitCostUsd),
  isActive: s.isActive,
  isLow: isLowStock(s),
});

@Injectable()
export class ConsumablesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async list(options: { includeInactive?: boolean } = {}): Promise<ConsumableDto[]> {
    const rows = await this.prisma.consumableStock.findMany({
      where: options.includeInactive ? {} : { isActive: true },
      orderBy: [{ type: 'asc' }, { name: 'asc' }],
    });
    return rows.map(toDto);
  }

  async get(id: string): Promise<ConsumableDto> {
    return toDto(await this.getRow(id));
  }

  private async getRow(
    id: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<StockRow> {
    const row = await db.consumableStock.findUnique({ where: { id } });
    if (!row) throw AppException.notFound('CONSUMABLE_NOT_FOUND', 'errors.notFound');
    return row;
  }

  async lowStock(): Promise<ConsumableDto[]> {
    return (await this.list()).filter((c) => c.isLow);
  }

  async create(
    input: ConsumableCreateInput,
    actor: Actor,
    ctx: RequestContext,
  ): Promise<ConsumableDto> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const row = await tx.consumableStock.create({
          data: {
            type: input.type,
            name: input.name,
            sku: input.sku ?? null,
            quantity: input.quantity,
            lowStockThreshold: input.lowStockThreshold,
            consumptionPerCard: input.consumptionPerCard,
            unitCostUsd: input.unitCostUsd ?? null,
          },
        });
        if (input.quantity > 0) {
          await tx.consumableLedger.create({
            data: {
              stockId: row.id,
              delta: input.quantity,
              balanceAfter: row.quantity,
              reason: 'STOCK_IN',
              note: 'Opening balance',
              createdById: actor.id,
            },
          });
        }
        await this.audit.record(
          {
            action: 'CONSUMABLE_ADJUSTED',
            entityType: 'ConsumableStock',
            entityId: row.id,
            actor: { userId: actor.id, username: actor.username },
            ctx,
            after: { event: 'CREATED', ...toDto(row) },
          },
          tx,
        );
        return toDto(row);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw AppException.conflict('SKU_TAKEN', 'errors.conflict');
      }
      throw error;
    }
  }

  async update(
    id: string,
    patch: ConsumableUpdateInput,
    actor: Actor,
    ctx: RequestContext,
  ): Promise<ConsumableDto> {
    const before = await this.getRow(id);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.consumableStock.update({
        where: { id },
        data: {
          ...(patch.name ? { name: patch.name } : {}),
          ...(patch.sku !== undefined ? { sku: patch.sku } : {}),
          ...(patch.lowStockThreshold !== undefined
            ? { lowStockThreshold: patch.lowStockThreshold }
            : {}),
          ...(patch.consumptionPerCard !== undefined
            ? { consumptionPerCard: patch.consumptionPerCard }
            : {}),
          ...(patch.unitCostUsd !== undefined ? { unitCostUsd: patch.unitCostUsd } : {}),
          ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
        },
      });
      await this.audit.record(
        {
          action: 'CONSUMABLE_ADJUSTED',
          entityType: 'ConsumableStock',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          before: toDto(before),
          after: { event: 'UPDATED', ...toDto(row) },
        },
        tx,
      );
      return toDto(row);
    });
  }

  /** Moves the balance atomically and records the ledger line. Never lets the balance go negative. */
  private async move(
    tx: Prisma.TransactionClient,
    id: string,
    delta: number,
    reason: 'STOCK_IN' | 'PRINT_JOB' | 'ADJUSTMENT' | 'WASTE',
    note: string | null,
    actor: Actor | null,
    printJobId?: string | null,
  ): Promise<{ row: StockRow; applied: number }> {
    // Row lock so concurrent prints/adjustments serialise on the same item.
    await tx.$queryRaw`SELECT id FROM "ConsumableStock" WHERE id = ${id}::uuid FOR UPDATE`;
    const current = await this.getRow(id, tx);
    const applied = delta < 0 ? -Math.min(-delta, current.quantity) : delta;
    if (reason !== 'PRINT_JOB' && delta < 0 && applied !== delta) {
      throw AppException.unprocessable(
        'STOCK_INSUFFICIENT',
        'errors.stockInsufficient',
        undefined,
        { available: current.quantity },
      );
    }
    const row = await tx.consumableStock.update({
      where: { id },
      data: { quantity: { increment: applied } },
    });
    await tx.consumableLedger.create({
      data: {
        stockId: id,
        delta: applied,
        balanceAfter: row.quantity,
        reason,
        note: applied !== delta ? `${note ?? ''} SHORTFALL ${delta - applied}`.trim() : note,
        createdById: actor?.id ?? null,
        printJobId: printJobId ?? null,
      },
    });
    return { row, applied };
  }

  async stockIn(
    id: string,
    input: StockInInput,
    actor: Actor,
    ctx: RequestContext,
  ): Promise<ConsumableDto> {
    return this.prisma.$transaction(async (tx) => {
      const { row } = await this.move(
        tx,
        id,
        input.quantity,
        'STOCK_IN',
        input.note ?? null,
        actor,
      );
      await this.audit.record(
        {
          action: 'CONSUMABLE_ADJUSTED',
          entityType: 'ConsumableStock',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          after: { event: 'STOCK_IN', quantity: input.quantity, balance: row.quantity },
        },
        tx,
      );
      return toDto(row);
    });
  }

  async adjust(
    id: string,
    input: StockAdjustInput,
    actor: Actor,
    ctx: RequestContext,
  ): Promise<ConsumableDto> {
    const result = await this.prisma.$transaction(async (tx) => {
      const { row } = await this.move(tx, id, input.delta, input.reason, input.note, actor);
      await this.audit.record(
        {
          action: 'CONSUMABLE_ADJUSTED',
          entityType: 'ConsumableStock',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          after: {
            event: input.reason,
            delta: input.delta,
            note: input.note,
            balance: row.quantity,
          },
        },
        tx,
      );
      return row;
    });
    await this.alertIfLow(result);
    return toDto(result);
  }

  /**
   * Deducts consumables for `cards` successfully printed cards from every active item with a
   * non-zero `consumptionPerCard`. A shortfall never blocks recording the print (the card physically
   * exists) — it is clamped at zero and noted in the ledger.
   */
  async deductForPrint(
    tx: Prisma.TransactionClient,
    cards: number,
    printJobId: string | null,
    actor: Actor | null,
  ): Promise<string[]> {
    const items = await tx.consumableStock.findMany({
      where: { isActive: true, consumptionPerCard: { gt: 0 } },
    });
    const touched: string[] = [];
    for (const item of items) {
      const { row } = await this.move(
        tx,
        item.id,
        -(item.consumptionPerCard * cards),
        'PRINT_JOB',
        `${cards} card(s)`,
        actor,
        printJobId,
      );
      touched.push(row.id);
    }
    return touched;
  }

  /** Raises one in-app alert per item per day once it reaches its threshold. */
  async alertIfLow(row: StockRow, now: Date = new Date()): Promise<void> {
    if (!isLowStock(row)) return;
    await this.notifications.notifyPermission('consumable:manage', {
      type: 'stock.low',
      titleKey: 'notifications.lowStock.title',
      bodyKey: 'notifications.lowStock.body',
      params: { item: row.name, quantity: row.quantity, threshold: row.lowStockThreshold },
      dedupeKey: `lowstock:${row.id}:${todayIsoDate(now)}`,
    });
  }

  async alertForIds(ids: string[]): Promise<void> {
    for (const id of ids) await this.alertIfLow(await this.getRow(id));
  }

  async ledger(options: { stockId?: string; page: number; pageSize: number }): Promise<
    Paginated<{
      id: string;
      stockId: string;
      item: string;
      delta: number;
      balanceAfter: number;
      reason: string;
      note: string | null;
      createdAt: string;
    }>
  > {
    const where: Prisma.ConsumableLedgerWhereInput = options.stockId
      ? { stockId: options.stockId }
      : {};
    const [rows, total] = await Promise.all([
      this.prisma.consumableLedger.findMany({
        where,
        include: { stock: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (options.page - 1) * options.pageSize,
        take: options.pageSize,
      }),
      this.prisma.consumableLedger.count({ where }),
    ]);
    return {
      items: rows.map((r) => ({
        id: r.id,
        stockId: r.stockId,
        item: r.stock.name,
        delta: r.delta,
        balanceAfter: r.balanceAfter,
        reason: r.reason,
        note: r.note,
        createdAt: r.createdAt.toISOString(),
      })),
      total,
      page: options.page,
      pageSize: options.pageSize,
    };
  }
}
