import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  LIVE_EVENTS,
  PRINT_EVENTS,
  paginationQuerySchema,
  printJobCompletedSchema,
  printJobDispatchedSchema,
  printJobFailedSchema,
  PRINT_JOB_STATUS_VALUES,
  uuidSchema,
  type Paginated,
  type PrintJobCompleted,
  type PrintJobCreateInput,
  type PrintJobFailed,
  type PrintJobStatus,
} from '@670pass/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { CardPrintingService } from '../cards/card-printing.service.js';
import { AppException } from '../common/errors/app-exception.js';
import type { RequestContext } from '../common/http/request-context.js';
import { APP_CONFIG, type AppConfig } from '../config/env.js';
import { Prisma } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StorageService } from '../storage/storage.service.js';
import { QrService } from '../verification/qr.service.js';
import { AgentsService, type AgentCapabilities } from './agents.service.js';
import { ASSET_FILES, assetKey, AssetSigner, type AssetFile } from './asset-signer.js';
import { CardRenderService } from './card-render.service.js';
import { AgentHub, LiveHub } from './hubs.js';

type Actor = { id: string; username: string };

export const printJobListQuerySchema = paginationQuerySchema.extend({
  status: z.enum(PRINT_JOB_STATUS_VALUES).optional(),
  agentId: uuidSchema.optional(),
  cardId: uuidSchema.optional(),
});
export type PrintJobListQuery = z.infer<typeof printJobListQuerySchema>;

const include = {
  card: { select: { id: true, cardSerialNo: true, person: { select: { fullName: true } } } },
  agent: { select: { id: true, name: true } },
  createdBy: { select: { id: true, fullName: true, username: true } },
} satisfies Prisma.PrintJobInclude;
type JobRow = Prisma.PrintJobGetPayload<{ include: typeof include }>;

export interface PrintJobDto {
  id: string;
  status: PrintJobStatus;
  priority: number;
  duplex: boolean;
  applyUv: boolean;
  encodeRfid: boolean;
  retryCount: number;
  errorCode: string | null;
  errorMessage: string | null;
  rfidUid: string | null;
  createdAt: string;
  dispatchedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  card: { id: string; cardSerialNo: string; personName: string };
  agent: { id: string; name: string };
  createdBy: { id: string; fullName: string };
}

const toDto = (j: JobRow): PrintJobDto => ({
  id: j.id,
  status: j.status,
  priority: j.priority,
  duplex: j.duplex,
  applyUv: j.applyUv,
  encodeRfid: j.encodeRfid,
  retryCount: j.retryCount,
  errorCode: j.errorCode,
  errorMessage: j.errorMessage,
  rfidUid: j.rfidUid,
  createdAt: j.createdAt.toISOString(),
  dispatchedAt: j.dispatchedAt?.toISOString() ?? null,
  startedAt: j.startedAt?.toISOString() ?? null,
  completedAt: j.completedAt?.toISOString() ?? null,
  card: { id: j.card.id, cardSerialNo: j.card.cardSerialNo, personName: j.card.person.fullName },
  agent: j.agent,
  createdBy: { id: j.createdBy.id, fullName: j.createdBy.fullName },
});

/** Result of handling an agent event: sent back to the agent as the Socket.IO acknowledgement. */
export type AckResult = { ok: true } | { ok: false; error: string };

const OPEN_STATUSES: PrintJobStatus[] = ['PENDING', 'DISPATCHED', 'PRINTING'];

@Injectable()
export class PrintJobsService {
  private readonly logger = new Logger(PrintJobsService.name);
  private readonly dispatching = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly printing: CardPrintingService,
    private readonly agents: AgentsService,
    private readonly render: CardRenderService,
    private readonly storage: StorageService,
    private readonly signer: AssetSigner,
    private readonly qr: QrService,
    private readonly notifications: NotificationsService,
    private readonly hub: AgentHub,
    private readonly live: LiveHub,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ───────────────────────── queries ─────────────────────────

  async list(query: PrintJobListQuery): Promise<Paginated<PrintJobDto>> {
    const where: Prisma.PrintJobWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.agentId ? { agentId: query.agentId } : {}),
      ...(query.cardId ? { cardId: query.cardId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.printJob.findMany({
        where,
        include,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.printJob.count({ where }),
    ]);
    return { items: rows.map(toDto), total, page: query.page, pageSize: query.pageSize };
  }

  private async row(id: string): Promise<JobRow> {
    const row = await this.prisma.printJob.findUnique({ where: { id }, include });
    if (!row) throw AppException.notFound('PRINT_JOB_NOT_FOUND', 'errors.printJobNotFound');
    return row;
  }

  async get(id: string): Promise<PrintJobDto> {
    return toDto(await this.row(id));
  }

  // ───────────────────────── creation ─────────────────────────

  /** Queues one job per card for a connected agent and starts sending them. */
  async create(
    input: PrintJobCreateInput,
    actor: Actor,
    ctx: RequestContext | null,
  ): Promise<PrintJobDto[]> {
    const agent = await this.agents.get(input.agentId);
    if (agent.status === 'REVOKED')
      throw AppException.notFound('AGENT_NOT_FOUND', 'errors.agentNotFound');
    if (!agent.pairingTokenHash)
      throw AppException.conflict('AGENT_NOT_PAIRED', 'errors.agentNotPaired');
    if (!this.hub.isConnected(agent.id))
      throw AppException.conflict('PRINTER_OFFLINE', 'errors.printerOffline');

    const caps = (agent.capabilitiesJson as AgentCapabilities | null) ?? null;
    const need = (flag: boolean, supported: boolean | undefined, feature: string) => {
      if (flag && !supported)
        throw AppException.unprocessable('AGENT_CAPABILITY', 'errors.agentCapability', { feature });
    };
    need(input.duplex, caps?.duplex, 'duplex');
    need(input.applyUv, caps?.uvPanel, 'UV');
    need(input.encodeRfid, caps?.rfidEncoder, 'RFID');

    const cardIds = [...new Set(input.cardIds)];
    // fail fast (before any card changes state) if QR content cannot be produced
    await this.qr.contentForCard(cardIds[0]!);
    await this.printing.enqueue(cardIds, actor, ctx);

    let rows: JobRow[];
    try {
      rows = await this.prisma.$transaction(async (tx) => {
        const batch = await tx.printBatch.create({
          data: { agentId: agent.id, createdById: actor.id },
        });
        const created: JobRow[] = [];
        for (const cardId of cardIds) {
          const job = await tx.printJob.create({
            data: {
              cardId,
              agentId: agent.id,
              batchId: batch.id,
              priority: input.priority,
              duplex: input.duplex,
              applyUv: input.applyUv,
              encodeRfid: input.encodeRfid,
              createdById: actor.id,
            },
            include,
          });
          await this.audit.record(
            {
              action: 'PRINT_JOB_CREATED',
              entityType: 'PrintJob',
              entityId: job.id,
              actor: { userId: actor.id, username: actor.username },
              ctx,
              after: {
                cardId,
                serial: job.card.cardSerialNo,
                agent: agent.name,
                duplex: input.duplex,
                applyUv: input.applyUv,
                encodeRfid: input.encodeRfid,
              },
            },
            tx,
          );
          created.push(job);
        }
        return created;
      });
    } catch (error) {
      for (const id of cardIds) await this.printing.releaseQueued(id, 'job creation failed', actor);
      throw error;
    }

    this.live.emit(LIVE_EVENTS.QUEUE_UPDATED, { reason: 'jobs.created' });
    // Rendering 300 DPI artwork takes a moment per card: answer now, send in the background.
    void this.dispatchMany(rows.map((r) => r.id)).catch((e: unknown) =>
      this.logger.error(`dispatch failed: ${String(e)}`),
    );
    return rows.map(toDto);
  }

  /** A failed job is retried as a brand-new job for the same card and settings. */
  async retry(id: string, actor: Actor, ctx: RequestContext | null): Promise<PrintJobDto[]> {
    const job = await this.row(id);
    if (job.status !== 'FAILED')
      throw AppException.conflict('JOB_NOT_RETRYABLE', 'errors.jobNotRetryable');
    return this.create(
      {
        cardIds: [job.cardId],
        agentId: job.agentId,
        priority: job.priority,
        duplex: job.duplex,
        applyUv: job.applyUv,
        encodeRfid: job.encodeRfid,
      },
      actor,
      ctx,
    );
  }

  // ───────────────────────── dispatch ─────────────────────────

  private async dispatchMany(ids: string[]): Promise<void> {
    for (const id of ids) await this.dispatch(id);
  }

  /** Renders the card, stores the encrypted assets and pushes the job to the agent. */
  async dispatch(jobId: string): Promise<void> {
    if (this.dispatching.has(jobId)) return;
    this.dispatching.add(jobId);
    try {
      const job = await this.row(jobId);
      if (job.status !== 'PENDING' && job.status !== 'DISPATCHED') return;
      if (!this.hub.isConnected(job.agentId)) return; // stays PENDING: re-sent when the agent connects

      let payload;
      try {
        payload = await this.prepareAssets(job);
      } catch (error) {
        await this.failWithoutAgent(job, 'RENDER_FAILED', (error as Error).message);
        return;
      }
      if (!this.hub.send(job.agentId, PRINT_EVENTS.PRINT_JOB_DISPATCHED, payload)) return;
      await this.prisma.printJob.updateMany({
        where: { id: jobId, status: { in: ['PENDING', 'DISPATCHED'] } },
        data: { status: 'DISPATCHED', dispatchedAt: new Date() },
      });
      this.emitProgress(jobId, 'DISPATCHED');
    } finally {
      this.dispatching.delete(jobId);
    }
  }

  private async prepareAssets(job: JobRow) {
    const sides: Array<[AssetFile, 'front' | 'back' | 'uv', boolean]> = [
      ['front.png', 'front', true],
      ['back.png', 'back', job.duplex],
      ['uv.png', 'uv', job.applyUv],
    ];
    const hashes: Partial<Record<AssetFile, string>> = {};
    for (const [file, side, wanted] of sides) {
      if (!wanted) continue;
      const png = await this.render.render(job.cardId, side);
      if (!png) continue; // e.g. the template has no UV overlay
      await this.storage.put(assetKey(job.id, file), png);
      hashes[file] = createHash('sha256').update(png).digest('hex');
    }
    const url = (file: AssetFile) => (hashes[file] ? this.signer.url(job.id, file) : null);
    const front = url('front.png');
    if (!front || !hashes['front.png']) throw new Error('front side could not be rendered');
    return printJobDispatchedSchema.parse({
      jobId: job.id,
      cardId: job.cardId,
      cardSerialNo: job.card.cardSerialNo,
      frontUrl: front.url,
      backUrl: url('back.png')?.url ?? null,
      uvUrl: url('uv.png')?.url ?? null,
      duplex: job.duplex && Boolean(hashes['back.png']),
      encodeRfid: job.encodeRfid,
      frontSha256: hashes['front.png'],
      backSha256: hashes['back.png'] ?? null,
      expiresAt: front.expiresAt.toISOString(),
    });
  }

  /** Re-sends everything an agent has not finished (called when it connects). */
  async flushAgent(agentId: string): Promise<void> {
    const jobs = await this.prisma.printJob.findMany({
      where: { agentId, status: { in: ['PENDING', 'DISPATCHED'] } },
      orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
      select: { id: true },
    });
    await this.dispatchMany(jobs.map((j) => j.id));
  }

  // ───────────────────────── agent events ─────────────────────────

  /**
   * AGENT_HELLO: the agent says which jobs it is working on. A PRINTING job it does not know about
   * was lost in a crash/restart, so it is failed (and retried) instead of hanging forever.
   */
  async onHello(agentId: string, activeJobIds: string[]): Promise<void> {
    const stale = await this.prisma.printJob.findMany({
      where: { agentId, status: 'PRINTING', id: { notIn: activeJobIds } },
      select: { id: true },
    });
    for (const { id } of stale) {
      await this.onFailed(agentId, {
        jobId: id,
        errorCode: 'AGENT_RESTARTED',
        errorMessage: 'The print agent restarted while this card was printing.',
        retryable: true,
        failedAt: new Date().toISOString(),
      });
    }
    await this.flushAgent(agentId);
  }

  private async owned(agentId: string, jobId: string): Promise<JobRow | null> {
    const job = await this.prisma.printJob.findUnique({ where: { id: jobId }, include });
    return job && job.agentId === agentId ? job : null;
  }

  async onStarted(agentId: string, jobId: string): Promise<AckResult> {
    const job = await this.owned(agentId, jobId);
    if (!job) return { ok: false, error: 'JOB_NOT_FOUND' };
    if (job.status === 'PRINTING') return { ok: true };
    if (job.status !== 'DISPATCHED' && job.status !== 'PENDING')
      return { ok: false, error: 'JOB_NOT_ACTIVE' };
    const claimed = await this.prisma.printJob.updateMany({
      where: { id: jobId, status: { in: ['PENDING', 'DISPATCHED'] } },
      data: { status: 'PRINTING', startedAt: new Date() },
    });
    if (claimed.count !== 1) return { ok: false, error: 'JOB_NOT_ACTIVE' };
    await this.printing
      .markPrinting(job.cardId)
      .catch((e: unknown) =>
        this.logger.warn(`markPrinting ${job.card.cardSerialNo}: ${String(e)}`),
      );
    this.emitProgress(jobId, 'PRINTING');
    return { ok: true };
  }

  async onCompleted(agentId: string, input: PrintJobCompleted): Promise<AckResult> {
    const payload = printJobCompletedSchema.parse(input);
    const job = await this.owned(agentId, payload.jobId);
    if (!job) return { ok: false, error: 'JOB_NOT_FOUND' };
    if (job.status === 'COMPLETED') {
      // Duplicate ack. It also repairs a card left behind when the first attempt died after the job
      // was claimed but before the card was booked (the agent keeps resending until it hears ok).
      await this.bookPrintedCard(job, job.rfidUid);
      return { ok: true };
    }
    if (job.status === 'CANCELLED' || job.status === 'FAILED')
      return { ok: false, error: 'JOB_NOT_ACTIVE' };

    // A chip UID already bound to another live card must not block the print being recorded.
    let rfidUid = payload.rfidUid?.toUpperCase() ?? null;
    let note: { code: string; message: string } | null = null;
    if (rfidUid) {
      const clash = await this.prisma.idCard.findFirst({
        where: {
          rfidUid,
          id: { not: job.cardId },
          status: { notIn: ['REVOKED', 'EXPIRED'] },
        },
        select: { cardSerialNo: true },
      });
      if (clash) {
        note = {
          code: 'RFID_IN_USE',
          message: `RFID ${rfidUid} is already assigned to ${clash.cardSerialNo}`,
        };
        rfidUid = null;
      }
    }

    const claimed = await this.prisma.printJob.updateMany({
      where: { id: job.id, status: { in: ['PENDING', 'DISPATCHED', 'PRINTING'] } },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(payload.finishedAt),
        rfidUid,
        errorCode: note?.code ?? null,
        errorMessage: note?.message ?? null,
      },
    });
    if (claimed.count !== 1) return { ok: true };

    await this.bookPrintedCard(job, rfidUid);
    await this.wipeAssets(job.id);
    this.emitProgress(job.id, 'COMPLETED');
    this.live.emit(LIVE_EVENTS.QUEUE_UPDATED, { reason: 'job.completed' });
    return { ok: true };
  }

  /** Moves the card to PRINTED. Idempotent: does nothing once the card has left the printing states. */
  private async bookPrintedCard(job: JobRow, rfidUid: string | null): Promise<void> {
    const card = await this.prisma.idCard.findUnique({
      where: { id: job.cardId },
      select: { status: true },
    });
    if (card?.status !== 'PRINTING' && card?.status !== 'QUEUED_PRINT') return;
    // The card may still be QUEUED_PRINT if the STARTED event was lost.
    await this.printing.markPrinting(job.cardId).catch(() => undefined);
    await this.printing.completePrint(job.cardId, {
      rfidUid,
      printJobId: job.id,
      actor: { id: job.createdBy.id, username: job.createdBy.username },
    });
  }

  async onFailed(agentId: string, input: PrintJobFailed): Promise<AckResult> {
    const payload = printJobFailedSchema.parse(input);
    const job = await this.owned(agentId, payload.jobId);
    if (!job) return { ok: false, error: 'JOB_NOT_FOUND' };
    if (job.status === 'FAILED' || job.status === 'COMPLETED' || job.status === 'CANCELLED')
      return { ok: true };

    const willRetry = payload.retryable && job.retryCount < this.config.printMaxRetries;
    const actor = { id: job.createdBy.id, username: job.createdBy.username };
    const reason = `${payload.errorCode}: ${payload.errorMessage}`.slice(0, 300);

    // put the card back where the next step expects it
    const card = await this.prisma.idCard.findUnique({
      where: { id: job.cardId },
      select: { status: true },
    });
    if (card?.status === 'PRINTING') {
      await this.printing.failPrint(job.cardId, { retry: willRetry, reason, actor });
    } else if (card?.status === 'QUEUED_PRINT' && !willRetry) {
      await this.printing.releaseQueued(job.cardId, reason, actor);
    }

    if (willRetry) {
      await this.prisma.printJob.update({
        where: { id: job.id },
        data: {
          status: 'PENDING',
          retryCount: { increment: 1 },
          errorCode: payload.errorCode,
          errorMessage: payload.errorMessage,
          startedAt: null,
        },
      });
      this.emitProgress(job.id, 'PENDING');
      const delay = this.config.printRetryDelayMs * (job.retryCount + 1);
      setTimeout(() => {
        void this.dispatch(job.id).catch((e: unknown) =>
          this.logger.error(`retry dispatch: ${String(e)}`),
        );
      }, delay).unref();
      return { ok: true };
    }

    await this.markFailed(job, payload.errorCode, payload.errorMessage);
    return { ok: true };
  }

  /** Terminal failure: record, notify the operators, free the stored artwork. */
  private async markFailed(job: JobRow, code: string, message: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.printJob.update({
        where: { id: job.id },
        data: {
          status: 'FAILED',
          errorCode: code,
          errorMessage: message.slice(0, 1000),
          completedAt: new Date(),
        },
      });
      await this.audit.record(
        {
          action: 'PRINT_JOB_FAILED',
          entityType: 'PrintJob',
          entityId: job.id,
          actor: { username: `agent:${job.agent.name}` },
          after: { serial: job.card.cardSerialNo, errorCode: code, errorMessage: message },
        },
        tx,
      );
    });
    await this.notifications.notifyPermission('print:execute', {
      type: 'print.failed',
      titleKey: 'notifications.printFailed.title',
      bodyKey: 'notifications.printFailed.body',
      params: { serial: job.card.cardSerialNo, error: message.slice(0, 160) },
      dedupeKey: `printfail:${job.id}`,
    });
    await this.wipeAssets(job.id);
    this.emitProgress(job.id, 'FAILED');
    this.live.emit(LIVE_EVENTS.QUEUE_UPDATED, { reason: 'job.failed' });
  }

  /** Failure that happened on the server (e.g. rendering) — the agent never saw the job. */
  private async failWithoutAgent(job: JobRow, code: string, message: string): Promise<void> {
    this.logger.warn(`job ${job.id} (${job.card.cardSerialNo}) failed: ${code} ${message}`);
    await this.printing.releaseQueued(job.cardId, `${code}: ${message}`, null);
    await this.markFailed(job, code, message);
  }

  // ───────────────────────── cancellation ─────────────────────────

  async cancel(id: string, actor: Actor, ctx: RequestContext | null): Promise<PrintJobDto> {
    const job = await this.row(id);
    if (job.status !== 'PENDING' && job.status !== 'DISPATCHED')
      throw AppException.conflict('JOB_NOT_CANCELLABLE', 'errors.jobNotCancellable');
    const claimed = await this.prisma.printJob.updateMany({
      where: { id, status: { in: ['PENDING', 'DISPATCHED'] } },
      data: { status: 'CANCELLED', completedAt: new Date() },
    });
    if (claimed.count !== 1)
      throw AppException.conflict('JOB_NOT_CANCELLABLE', 'errors.jobNotCancellable');
    await this.printing.releaseQueued(job.cardId, 'print job cancelled', actor);
    await this.audit.record({
      action: 'PRINT_JOB_CANCELLED',
      entityType: 'PrintJob',
      entityId: id,
      actor: { userId: actor.id, username: actor.username },
      ctx,
      after: { serial: job.card.cardSerialNo },
    });
    this.hub.send(job.agentId, PRINT_EVENTS.PRINT_JOB_CANCELLED, { jobId: id });
    await this.wipeAssets(id);
    this.emitProgress(id, 'CANCELLED');
    this.live.emit(LIVE_EVENTS.QUEUE_UPDATED, { reason: 'job.cancelled' });
    return this.get(id);
  }

  /** When an agent is revoked nothing it still holds can ever complete. */
  async abandonAgentJobs(agentId: string, actor: Actor): Promise<void> {
    const jobs = await this.prisma.printJob.findMany({
      where: { agentId, status: { in: OPEN_STATUSES } },
      include,
    });
    for (const job of jobs) {
      await this.prisma.printJob.update({
        where: { id: job.id },
        data: { status: 'CANCELLED', completedAt: new Date(), errorCode: 'AGENT_REVOKED' },
      });
      const card = await this.prisma.idCard.findUnique({
        where: { id: job.cardId },
        select: { status: true },
      });
      if (card?.status === 'PRINTING')
        await this.printing.failPrint(job.cardId, { retry: false, reason: 'agent revoked', actor });
      else await this.printing.releaseQueued(job.cardId, 'agent revoked', actor);
      await this.wipeAssets(job.id);
      this.emitProgress(job.id, 'CANCELLED');
    }
    if (jobs.length > 0) this.live.emit(LIVE_EVENTS.QUEUE_UPDATED, { reason: 'agent.revoked' });
  }

  // ───────────────────────── helpers ─────────────────────────

  private async wipeAssets(jobId: string): Promise<void> {
    await Promise.all(
      ASSET_FILES.map((file) => this.storage.delete(assetKey(jobId, file)).catch(() => undefined)),
    );
  }

  private emitProgress(jobId: string, status: PrintJobStatus): void {
    this.live.emit(LIVE_EVENTS.PRINT_JOB_PROGRESS, { jobId, status });
  }
}
