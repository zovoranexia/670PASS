import { Injectable } from '@nestjs/common';
import { PRINT_EVENTS, type AgentHeartbeat } from '@670pass/shared';
import type { Socket } from 'socket.io';

export interface AgentRuntime {
  printerReady: boolean;
  printerStatus?: string;
  ribbonRemainingPercent?: number;
  cardsRemaining?: number;
  at: string;
}

/**
 * Registry of the live agent connections. It exists so the job service can push to an agent
 * without depending on the gateway (the gateway depends on the job service) — no circular imports.
 */
@Injectable()
export class AgentHub {
  private readonly sockets = new Map<string, Socket>();
  private readonly runtime = new Map<string, AgentRuntime>();

  /** Registers the agent's socket; an older connection of the same agent is dropped. */
  register(agentId: string, socket: Socket): void {
    const previous = this.sockets.get(agentId);
    this.sockets.set(agentId, socket);
    if (previous && previous.id !== socket.id) previous.disconnect(true);
  }

  /** Returns true when `socket` was the agent's current connection (false: it was superseded). */
  unregister(agentId: string, socket: Socket): boolean {
    if (this.sockets.get(agentId)?.id !== socket.id) return false;
    this.sockets.delete(agentId);
    this.runtime.delete(agentId);
    return true;
  }

  isConnected(agentId: string): boolean {
    return this.sockets.get(agentId)?.connected === true;
  }

  send(agentId: string, event: string, payload: unknown): boolean {
    const socket = this.sockets.get(agentId);
    if (!socket?.connected) return false;
    socket.emit(event, payload);
    return true;
  }

  /** Tells the agent it was revoked and closes the connection. */
  revoke(agentId: string): void {
    const socket = this.sockets.get(agentId);
    if (!socket) return;
    socket.emit(PRINT_EVENTS.AGENT_REVOKED, { agentId });
    this.sockets.delete(agentId);
    this.runtime.delete(agentId);
    socket.disconnect(true);
  }

  setRuntime(agentId: string, hb: Omit<AgentHeartbeat, 'agentId'>, now = new Date()): void {
    this.runtime.set(agentId, { ...hb, at: now.toISOString() });
  }

  getRuntime(agentId: string): AgentRuntime | null {
    return this.runtime.get(agentId) ?? null;
  }
}

/** Fan-out to browsers connected to the /live namespace (same decoupling as AgentHub). */
@Injectable()
export class LiveHub {
  private sink: ((event: string, payload: unknown) => void) | null = null;

  attach(sink: (event: string, payload: unknown) => void): void {
    this.sink = sink;
  }

  emit(event: string, payload: unknown = {}): void {
    this.sink?.(event, payload);
  }
}
