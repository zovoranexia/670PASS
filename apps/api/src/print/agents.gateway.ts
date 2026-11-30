import { Logger } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import {
  PRINT_EVENTS,
  SOCKET_NAMESPACES,
  agentHeartbeatSchema,
  printJobCompletedSchema,
  printJobFailedSchema,
  uuidSchema,
} from '@670pass/shared';
import type { Namespace, Socket } from 'socket.io';
import { z } from 'zod';
import { AgentsService } from './agents.service.js';
import { AgentHub } from './hubs.js';
import { PrintJobsService, type AckResult } from './print-jobs.service.js';

const helloSchema = z.object({
  machineName: z.string().max(120).optional(),
  agentVersion: z.string().max(40).optional(),
  printerModel: z.string().max(120).nullish(),
  capabilities: z
    .object({
      duplex: z.boolean(),
      uvPanel: z.boolean(),
      rfidEncoder: z.boolean(),
      driver: z.string().max(60),
    })
    .optional(),
  /** Jobs the agent is processing right now (lets the server detect jobs lost in a restart) */
  activeJobIds: z.array(uuidSchema).max(500).default([]),
});

const startedSchema = z.object({ jobId: uuidSchema });

const INVALID: AckResult = { ok: false, error: 'INVALID_PAYLOAD' };

/**
 * `/agents` namespace: the Windows print agents. Authentication happens in the handshake
 * (`auth: { agentId, token }`); every later message is attributed to that agent, never to an id the
 * client puts in the payload.
 */
@WebSocketGateway({ namespace: SOCKET_NAMESPACES.AGENTS, maxHttpBufferSize: 1_000_000 })
export class AgentsGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(AgentsGateway.name);

  constructor(
    private readonly agents: AgentsService,
    private readonly jobs: PrintJobsService,
    private readonly hub: AgentHub,
  ) {}

  afterInit(namespace: Namespace): void {
    namespace.use((socket, next) => {
      const auth = socket.handshake.auth as { agentId?: unknown; token?: unknown } | undefined;
      const agentId = typeof auth?.agentId === 'string' ? auth.agentId : '';
      const token = typeof auth?.token === 'string' ? auth.token : '';
      if (!uuidSchema.safeParse(agentId).success || !token) return next(new Error('UNAUTHORIZED'));
      this.agents
        .authenticate(agentId, token)
        .then((agent) => {
          if (!agent) return next(new Error('UNAUTHORIZED'));
          socket.data.agentId = agent.id;
          next();
        })
        .catch(() => next(new Error('UNAUTHORIZED')));
    });
    void this.agents.resetStaleOnline().catch((e: unknown) => this.logger.warn(String(e)));
  }

  async handleConnection(socket: Socket): Promise<void> {
    const agentId = socket.data.agentId as string;
    this.hub.register(agentId, socket);
    await this.agents.markOnline(agentId);
    this.logger.log(`agent ${agentId} connected`);
  }

  async handleDisconnect(socket: Socket): Promise<void> {
    const agentId = socket.data.agentId as string | undefined;
    if (!agentId) return;
    // only the agent's current connection counts: a reconnect replaces the old socket first
    if (this.hub.unregister(agentId, socket)) {
      try {
        await this.agents.markOffline(agentId);
        this.logger.log(`agent ${agentId} disconnected`);
      } catch (error) {
        // e.g. the database is already gone during shutdown: nothing to record
        this.logger.warn(`could not mark agent ${agentId} offline: ${String(error).slice(0, 120)}`);
      }
    }
  }

  @SubscribeMessage(PRINT_EVENTS.AGENT_HELLO)
  async hello(@ConnectedSocket() socket: Socket, @MessageBody() body: unknown): Promise<AckResult> {
    const parsed = helloSchema.safeParse(body ?? {});
    if (!parsed.success) return INVALID;
    const agentId = socket.data.agentId as string;
    await this.agents.markOnline(agentId, parsed.data);
    // sending queued jobs involves rendering: acknowledge the hello first
    void this.jobs
      .onHello(agentId, parsed.data.activeJobIds)
      .catch((e: unknown) => this.logger.error(`hello handling failed: ${String(e)}`));
    return { ok: true };
  }

  @SubscribeMessage(PRINT_EVENTS.AGENT_HEARTBEAT)
  async heartbeat(
    @ConnectedSocket() socket: Socket,
    @MessageBody() body: unknown,
  ): Promise<AckResult> {
    const agentId = socket.data.agentId as string;
    const parsed = agentHeartbeatSchema.safeParse({ ...(body as object), agentId });
    if (!parsed.success) return INVALID;
    const { agentId: _id, ...runtime } = parsed.data;
    this.hub.setRuntime(agentId, runtime);
    await this.agents.heartbeat(agentId);
    return { ok: true };
  }

  @SubscribeMessage(PRINT_EVENTS.PRINT_JOB_STARTED)
  async started(
    @ConnectedSocket() socket: Socket,
    @MessageBody() body: unknown,
  ): Promise<AckResult> {
    const parsed = startedSchema.safeParse(body);
    if (!parsed.success) return INVALID;
    return this.jobs.onStarted(socket.data.agentId as string, parsed.data.jobId);
  }

  @SubscribeMessage(PRINT_EVENTS.PRINT_JOB_COMPLETED)
  async completed(
    @ConnectedSocket() socket: Socket,
    @MessageBody() body: unknown,
  ): Promise<AckResult> {
    const parsed = printJobCompletedSchema.safeParse(body);
    if (!parsed.success) return INVALID;
    return this.jobs.onCompleted(socket.data.agentId as string, parsed.data);
  }

  @SubscribeMessage(PRINT_EVENTS.PRINT_JOB_FAILED)
  async failed(
    @ConnectedSocket() socket: Socket,
    @MessageBody() body: unknown,
  ): Promise<AckResult> {
    const parsed = printJobFailedSchema.safeParse(body);
    if (!parsed.success) return INVALID;
    return this.jobs.onFailed(socket.data.agentId as string, parsed.data);
  }
}
