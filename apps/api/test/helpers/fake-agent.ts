import { createServer } from 'node:net';
import { PRINT_EVENTS, SOCKET_NAMESPACES, type PrintJobDispatched } from '@670pass/shared';
import { io, type Socket } from 'socket.io-client';

export interface Ack {
  ok: boolean;
  error?: string;
}

/** A stand-in for the Windows Print Agent: speaks the real protocol over a real Socket.IO socket. */
export class FakeAgent {
  readonly jobs: PrintJobDispatched[] = [];
  readonly cancelled: string[] = [];
  revoked = false;
  private waiters: Array<() => void> = [];

  private constructor(readonly socket: Socket) {
    socket.on(PRINT_EVENTS.PRINT_JOB_DISPATCHED, (job: PrintJobDispatched) => {
      this.jobs.push(job);
      this.notify();
    });
    socket.on(PRINT_EVENTS.PRINT_JOB_CANCELLED, ({ jobId }: { jobId: string }) => {
      this.cancelled.push(jobId);
      this.notify();
    });
    socket.on(PRINT_EVENTS.AGENT_REVOKED, () => {
      this.revoked = true;
      this.notify();
    });
  }

  /** Resolves once connected; rejects with the server's reason (e.g. UNAUTHORIZED). */
  static connect(baseUrl: string, agentId: string, token: string): Promise<FakeAgent> {
    const socket = io(`${baseUrl}${SOCKET_NAMESPACES.AGENTS}`, {
      auth: { agentId, token },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    return new Promise((resolve, reject) => {
      socket.once('connect', () => resolve(new FakeAgent(socket)));
      socket.once('connect_error', (error) => {
        socket.close();
        reject(error);
      });
    });
  }

  private notify(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w();
  }

  /** Waits until `predicate()` holds (re-checked whenever something arrives). */
  async until(predicate: () => boolean, timeoutMs = 8000, label = 'condition'): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`timed out waiting for ${label}`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(left, 100));
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  waitForJobs(count: number, timeoutMs?: number): Promise<void> {
    return this.until(() => this.jobs.length >= count, timeoutMs, `${count} dispatched job(s)`);
  }

  emit(event: string, payload: unknown): Promise<Ack> {
    return this.socket.timeout(5000).emitWithAck(event, payload) as Promise<Ack>;
  }

  hello(extra: Record<string, unknown> = {}): Promise<Ack> {
    return this.emit(PRINT_EVENTS.AGENT_HELLO, {
      machineName: 'TEST-PC',
      agentVersion: '1.0.0',
      printerModel: 'Test Printer',
      capabilities: { duplex: true, uvPanel: false, rfidEncoder: true, driver: 'Test' },
      activeJobIds: [],
      ...extra,
    });
  }

  started(jobId: string): Promise<Ack> {
    return this.emit(PRINT_EVENTS.PRINT_JOB_STARTED, { jobId });
  }

  completed(jobId: string, rfidUid?: string): Promise<Ack> {
    return this.emit(PRINT_EVENTS.PRINT_JOB_COMPLETED, {
      jobId,
      cardsPrinted: 1,
      finishedAt: new Date().toISOString(),
      ...(rfidUid ? { rfidUid } : {}),
    });
  }

  failed(jobId: string, retryable = true, errorCode = 'PRINTER_JAM'): Promise<Ack> {
    return this.emit(PRINT_EVENTS.PRINT_JOB_FAILED, {
      jobId,
      errorCode,
      errorMessage: 'Card jam in the printer',
      retryable,
      failedAt: new Date().toISOString(),
    });
  }

  heartbeat(extra: Record<string, unknown> = {}): Promise<Ack> {
    return this.emit(PRINT_EVENTS.AGENT_HEARTBEAT, {
      printerReady: true,
      ribbonRemainingPercent: 80,
      cardsRemaining: 120,
      ...extra,
    });
  }

  close(): void {
    this.socket.close();
  }
}

/** A free TCP port (the API under test must listen for real, because of WebSockets). */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}
