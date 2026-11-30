import { randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  LIVE_EVENTS,
  agentPairRequestSchema,
  type AgentPairRequest,
  type AgentPairResponse,
  type PrintAgentStatus,
} from '@670pass/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { randomToken, sha256Hex } from '../common/crypto/aes-gcm.js';
import { AppException } from '../common/errors/app-exception.js';
import type { RequestContext } from '../common/http/request-context.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AgentHub, LiveHub, type AgentRuntime } from './hubs.js';

export const agentCreateSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, { message: 'validation.tooShort' })
    .max(80, { message: 'validation.tooLong' }),
});
export type AgentCreateInput = z.infer<typeof agentCreateSchema>;

export interface AgentCapabilities {
  duplex: boolean;
  uvPanel: boolean;
  rfidEncoder: boolean;
  driver: string;
}

export interface AgentDto {
  id: string;
  name: string;
  machineName: string | null;
  agentVersion: string | null;
  printerModel: string | null;
  capabilities: AgentCapabilities | null;
  status: PrintAgentStatus;
  /** True only while the agent's socket is connected right now */
  online: boolean;
  lastHeartbeatAt: string | null;
  /** A pairing code is outstanding (agent not paired yet, or being re-paired) */
  pairingPending: boolean;
  pairingCodeExpiresAt: string | null;
  runtime: AgentRuntime | null;
  createdAt: string;
}

const PAIRING_TTL_MS = 15 * 60_000;
/** No 0/O/1/I/L: the code is read aloud and typed by hand. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const TOKEN_PREFIX = 'p670a_';

type AgentRow = Awaited<ReturnType<PrismaService['printAgent']['findUniqueOrThrow']>>;
type Actor = { id: string; username: string };

export function generatePairingCode(): string {
  const bytes = randomBytes(12);
  const chars = Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]!);
  return [chars.slice(0, 4), chars.slice(4, 8), chars.slice(8, 12)]
    .map((g) => g.join(''))
    .join('-');
}

@Injectable()
export class AgentsService {
  private readonly logger = new Logger(AgentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly hub: AgentHub,
    private readonly live: LiveHub,
  ) {}

  toDto(row: AgentRow, now = new Date()): AgentDto {
    return {
      id: row.id,
      name: row.name,
      machineName: row.machineName,
      agentVersion: row.agentVersion,
      printerModel: row.printerModel,
      capabilities: (row.capabilitiesJson as AgentCapabilities | null) ?? null,
      status: row.status,
      online: this.hub.isConnected(row.id),
      lastHeartbeatAt: row.lastHeartbeatAt?.toISOString() ?? null,
      pairingPending: Boolean(
        row.pairingCodeHash && row.pairingCodeExpiresAt && row.pairingCodeExpiresAt > now,
      ),
      pairingCodeExpiresAt: row.pairingCodeExpiresAt?.toISOString() ?? null,
      runtime: this.hub.getRuntime(row.id),
      createdAt: row.createdAt.toISOString(),
    };
  }

  async list(): Promise<AgentDto[]> {
    const rows = await this.prisma.printAgent.findMany({
      where: { status: { not: 'REVOKED' } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => this.toDto(r));
  }

  async get(id: string): Promise<AgentRow> {
    const row = await this.prisma.printAgent.findUnique({ where: { id } });
    if (!row) throw AppException.notFound('AGENT_NOT_FOUND', 'errors.agentNotFound');
    return row;
  }

  /** Registers a print station and returns its one-time pairing code (shown once). */
  async create(
    input: AgentCreateInput,
    actor: Actor,
    ctx: RequestContext,
  ): Promise<{ agent: AgentDto; pairingCode: string; expiresAt: string }> {
    const code = generatePairingCode();
    const expiresAt = new Date(Date.now() + PAIRING_TTL_MS);
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.printAgent.create({
        data: {
          name: input.name,
          status: 'PENDING_PAIRING',
          pairingCodeHash: sha256Hex(code),
          pairingCodeExpiresAt: expiresAt,
        },
      });
      await this.audit.record(
        {
          action: 'PRINT_AGENT_CREATED',
          entityType: 'PrintAgent',
          entityId: created.id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          after: { name: created.name },
        },
        tx,
      );
      return created;
    });
    this.live.emit(LIVE_EVENTS.AGENT_STATUS_CHANGED, { agentId: row.id });
    return { agent: this.toDto(row), pairingCode: code, expiresAt: expiresAt.toISOString() };
  }

  /**
   * Issues a fresh pairing code for an existing agent. The current token stops working at once and
   * a connected agent is disconnected: re-pairing is how a compromised or replaced PC is handled.
   */
  async regeneratePairing(
    id: string,
    actor: Actor,
    ctx: RequestContext,
  ): Promise<{ agent: AgentDto; pairingCode: string; expiresAt: string }> {
    const agent = await this.get(id);
    if (agent.status === 'REVOKED')
      throw AppException.notFound('AGENT_NOT_FOUND', 'errors.agentNotFound');
    const code = generatePairingCode();
    const expiresAt = new Date(Date.now() + PAIRING_TTL_MS);
    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.printAgent.update({
        where: { id },
        data: {
          pairingCodeHash: sha256Hex(code),
          pairingCodeExpiresAt: expiresAt,
          pairingTokenHash: null,
          status: 'PENDING_PAIRING',
        },
      });
      await this.audit.record(
        {
          action: 'PRINT_AGENT_CREATED',
          entityType: 'PrintAgent',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          after: { name: updated.name, event: 'REPAIR_REQUESTED' },
        },
        tx,
      );
      return updated;
    });
    this.hub.revoke(id);
    this.live.emit(LIVE_EVENTS.AGENT_STATUS_CHANGED, { agentId: id });
    return { agent: this.toDto(row), pairingCode: code, expiresAt: expiresAt.toISOString() };
  }

  /** Public endpoint: exchanges the one-time code for the persistent agent token. */
  async pair(input: AgentPairRequest, ctx: RequestContext): Promise<AgentPairResponse> {
    const request = agentPairRequestSchema.parse(input);
    const agent = await this.prisma.printAgent.findUnique({
      where: { pairingCodeHash: sha256Hex(request.pairingCode.toUpperCase()) },
    });
    if (
      !agent ||
      agent.status === 'REVOKED' ||
      !agent.pairingCodeExpiresAt ||
      agent.pairingCodeExpiresAt <= new Date()
    ) {
      throw AppException.unprocessable('PAIRING_CODE_INVALID', 'errors.pairingCodeInvalid');
    }

    const token = `${TOKEN_PREFIX}${randomToken(32)}`;
    const row = await this.prisma.$transaction(async (tx) => {
      // compare-and-swap: a code can be redeemed exactly once, even under concurrency
      const claimed = await tx.printAgent.updateMany({
        where: { id: agent.id, pairingCodeHash: agent.pairingCodeHash },
        data: { pairingCodeHash: null, pairingCodeExpiresAt: null },
      });
      if (claimed.count !== 1)
        throw AppException.unprocessable('PAIRING_CODE_INVALID', 'errors.pairingCodeInvalid');
      const updated = await tx.printAgent.update({
        where: { id: agent.id },
        data: {
          pairingTokenHash: sha256Hex(token),
          machineName: request.machineName,
          agentVersion: request.agentVersion,
          printerModel: request.printerModel ?? null,
          capabilitiesJson: request.capabilities,
          status: 'OFFLINE',
        },
      });
      await this.audit.record(
        {
          action: 'PRINT_AGENT_PAIRED',
          entityType: 'PrintAgent',
          entityId: agent.id,
          actor: { username: `agent:${agent.name}` },
          ctx,
          after: { machineName: request.machineName, printerModel: request.printerModel ?? null },
        },
        tx,
      );
      return updated;
    });
    this.live.emit(LIVE_EVENTS.AGENT_STATUS_CHANGED, { agentId: row.id });
    return { agentId: row.id, agentToken: token };
  }

  /** Resolves an agent token (WebSocket handshake). Null for unknown / revoked agents. */
  async authenticate(agentId: string, token: string): Promise<AgentRow | null> {
    if (!token.startsWith(TOKEN_PREFIX)) return null;
    const row = await this.prisma.printAgent.findUnique({
      where: { pairingTokenHash: sha256Hex(token) },
    });
    if (!row || row.id !== agentId || row.status === 'REVOKED') return null;
    return row;
  }

  async markOnline(
    id: string,
    hello?: {
      machineName?: string;
      agentVersion?: string;
      printerModel?: string | null;
      capabilities?: AgentCapabilities;
    },
  ): Promise<void> {
    await this.prisma.printAgent.update({
      where: { id },
      data: {
        status: 'ONLINE',
        lastHeartbeatAt: new Date(),
        ...(hello?.machineName ? { machineName: hello.machineName } : {}),
        ...(hello?.agentVersion ? { agentVersion: hello.agentVersion } : {}),
        ...(hello?.printerModel ? { printerModel: hello.printerModel } : {}),
        ...(hello?.capabilities
          ? { capabilitiesJson: hello.capabilities as unknown as Prisma.InputJsonValue }
          : {}),
      },
    });
    this.live.emit(LIVE_EVENTS.AGENT_STATUS_CHANGED, { agentId: id });
  }

  async markOffline(id: string): Promise<void> {
    await this.prisma.printAgent.updateMany({
      where: { id, status: 'ONLINE' },
      data: { status: 'OFFLINE' },
    });
    this.live.emit(LIVE_EVENTS.AGENT_STATUS_CHANGED, { agentId: id });
  }

  async heartbeat(id: string): Promise<void> {
    await this.prisma.printAgent.updateMany({
      where: { id, status: { in: ['ONLINE', 'OFFLINE'] } },
      data: { lastHeartbeatAt: new Date(), status: 'ONLINE' },
    });
    this.live.emit(LIVE_EVENTS.AGENT_STATUS_CHANGED, { agentId: id });
  }

  /** Revokes the agent for good (its jobs are cancelled by the caller). */
  async revoke(id: string, actor: Actor, ctx: RequestContext): Promise<AgentRow> {
    const agent = await this.get(id);
    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.printAgent.update({
        where: { id },
        data: {
          status: 'REVOKED',
          pairingTokenHash: null,
          pairingCodeHash: null,
          pairingCodeExpiresAt: null,
        },
      });
      await this.audit.record(
        {
          action: 'PRINT_AGENT_REVOKED',
          entityType: 'PrintAgent',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          before: { status: agent.status },
          after: { status: 'REVOKED', name: agent.name },
        },
        tx,
      );
      return updated;
    });
    this.hub.revoke(id);
    this.live.emit(LIVE_EVENTS.AGENT_STATUS_CHANGED, { agentId: id });
    return row;
  }

  /** After an API restart no socket survives: agents recorded as ONLINE are really OFFLINE. */
  async resetStaleOnline(): Promise<void> {
    const reset = await this.prisma.printAgent.updateMany({
      where: { status: 'ONLINE' },
      data: { status: 'OFFLINE' },
    });
    if (reset.count > 0) this.logger.log(`Marked ${reset.count} agent(s) offline after restart`);
  }
}
