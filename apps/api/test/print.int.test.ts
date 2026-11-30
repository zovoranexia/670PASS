import { createHash } from 'node:crypto';
import { LIVE_EVENTS, SOCKET_NAMESPACES } from '@670pass/shared';
import { io } from 'socket.io-client';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { API, bearer, http } from './helpers/fixtures.js';
import { FakeAgent, freePort } from './helpers/fake-agent.js';
import { HAS_DB, createTestApp, type TestContext } from './helpers/test-app.js';
import { cardAt, statusOf, type World, createWorld } from './helpers/world.js';

describe.skipIf(!HAS_DB)('print bridge: agents, jobs, rendering, WebSocket protocol', () => {
  let ctx: TestContext;
  let w: World;
  let baseUrl: string;
  const open: FakeAgent[] = [];

  beforeAll(async () => {
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    ctx = await createTestApp({
      UNLICENSED_PROFILE_CAP: '1000',
      PORT: String(port),
      PUBLIC_BASE_URL: baseUrl,
      PRINT_RETRY_DELAY_MS: '30',
      PRINT_MAX_RETRIES: '1',
    });
    w = await createWorld(ctx);
    await ctx.app.listen(port, '127.0.0.1');
  });
  afterEach(() => {
    while (open.length) open.pop()!.close();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const post = (path: string, token: string, body: object = {}) =>
    http(ctx).post(`${API}${path}`).set(bearer(token)).send(body);
  const get = (path: string, token: string) => http(ctx).get(`${API}${path}`).set(bearer(token));

  /** Creates, pairs and connects an agent (like a freshly installed station). */
  async function station(name = 'Gate printer', caps: Record<string, unknown> = {}) {
    const created = await post('/print/agents', w.tokens.operator, { name });
    expect(created.status).toBe(201);
    const paired = await http(ctx)
      .post(`${API}/print/agents/pair`)
      .send({
        pairingCode: created.body.pairingCode,
        machineName: 'TEST-PC',
        agentVersion: '1.0.0',
        printerModel: 'Test Printer',
        capabilities: { duplex: true, uvPanel: false, rfidEncoder: true, driver: 'Test', ...caps },
      });
    expect(paired.status).toBe(200);
    const agentId = paired.body.agentId as string;
    const token = paired.body.agentToken as string;
    const agent = await FakeAgent.connect(baseUrl, agentId, token);
    open.push(agent);
    await agent.hello({
      capabilities: { duplex: true, uvPanel: false, rfidEncoder: true, driver: 'Test', ...caps },
    });
    return { agent, agentId, token };
  }

  const createJobs = (agentId: string, cardIds: string[], extra: object = {}) =>
    post('/print/jobs', w.tokens.operator, { cardIds, agentId, ...extra });

  async function jobStatus(jobId: string) {
    return (await ctx.prisma.printJob.findUniqueOrThrow({ where: { id: jobId } })).status;
  }

  describe('agent registration and pairing', () => {
    it('lets only print managers create agents and issues a one-time code', async () => {
      expect((await post('/print/agents', w.tokens.hr, { name: 'Nope' })).status).toBe(403);
      const res = await post('/print/agents', w.tokens.operator, { name: 'Front desk' });
      expect(res.status).toBe(201);
      expect(res.body.pairingCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      expect(res.body.agent).toMatchObject({
        name: 'Front desk',
        status: 'PENDING_PAIRING',
        pairingPending: true,
      });
      const row = await ctx.prisma.printAgent.findUniqueOrThrow({
        where: { id: res.body.agent.id },
      });
      // only the hash of the code is stored
      expect(row.pairingCodeHash).toHaveLength(64);
      expect(JSON.stringify(row)).not.toContain(res.body.pairingCode);
    });

    it('exchanges a valid code for a token exactly once and rejects bad or expired codes', async () => {
      const created = await post('/print/agents', w.tokens.operator, { name: 'Once' });
      const body = {
        pairingCode: created.body.pairingCode,
        machineName: 'PC-1',
        agentVersion: '1.0.0',
        capabilities: {
          duplex: true,
          uvPanel: false,
          rfidEncoder: false,
          driver: 'WindowsSpooler',
        },
      };
      const wrong = await http(ctx)
        .post(`${API}/print/agents/pair`)
        .send({ ...body, pairingCode: 'AAAA-BBBB-CCCC' });
      expect(wrong.status).toBe(422);
      expect(wrong.body.code).toBe('PAIRING_CODE_INVALID');
      expect(
        (
          await http(ctx)
            .post(`${API}/print/agents/pair`)
            .send({ ...body, pairingCode: 'nope' })
        ).status,
      ).toBe(400);

      const ok = await http(ctx).post(`${API}/print/agents/pair`).send(body);
      expect(ok.status).toBe(200);
      expect(ok.body.agentToken).toMatch(/^p670a_/);
      const row = await ctx.prisma.printAgent.findUniqueOrThrow({ where: { id: ok.body.agentId } });
      expect(row).toMatchObject({ status: 'OFFLINE', machineName: 'PC-1', pairingCodeHash: null });
      expect(row.pairingTokenHash).toHaveLength(64);
      expect(JSON.stringify(row)).not.toContain(ok.body.agentToken);

      expect((await http(ctx).post(`${API}/print/agents/pair`).send(body)).status).toBe(422); // single use

      const expired = await post('/print/agents', w.tokens.operator, { name: 'Late' });
      await ctx.prisma.printAgent.update({
        where: { id: expired.body.agent.id },
        data: { pairingCodeExpiresAt: new Date(Date.now() - 1000) },
      });
      expect(
        (
          await http(ctx)
            .post(`${API}/print/agents/pair`)
            .send({ ...body, pairingCode: expired.body.pairingCode })
        ).status,
      ).toBe(422);
    });

    it('only accepts a socket that presents the right agent id and token', async () => {
      const { agentId, token } = await station('Auth test');
      await expect(FakeAgent.connect(baseUrl, agentId, 'p670a_wrong')).rejects.toThrow(
        'UNAUTHORIZED',
      );
      await expect(FakeAgent.connect(baseUrl, crypto.randomUUID(), token)).rejects.toThrow(
        'UNAUTHORIZED',
      );
      await expect(FakeAgent.connect(baseUrl, 'not-a-uuid', token)).rejects.toThrow('UNAUTHORIZED');
      const list = await get('/print/agents', w.tokens.operator);
      const me = list.body.find((a: { id: string }) => a.id === agentId);
      expect(me).toMatchObject({ online: true, status: 'ONLINE', machineName: 'TEST-PC' });
    });

    it('records heartbeat telemetry and marks the agent offline on disconnect', async () => {
      const { agent, agentId } = await station('Telemetry');
      expect((await agent.heartbeat({ ribbonRemainingPercent: 42, cardsRemaining: 7 })).ok).toBe(
        true,
      );
      const list = await get('/print/agents', w.tokens.operator);
      expect(list.body.find((a: { id: string }) => a.id === agentId).runtime).toMatchObject({
        printerReady: true,
        ribbonRemainingPercent: 42,
        cardsRemaining: 7,
      });
      expect((await agent.emit('AGENT_HEARTBEAT', { printerReady: 'yes' })).error).toBe(
        'INVALID_PAYLOAD',
      );
      agent.close();
      await new Promise((r) => setTimeout(r, 300));
      const after = await ctx.prisma.printAgent.findUniqueOrThrow({ where: { id: agentId } });
      expect(after.status).toBe('OFFLINE');
    });
  });

  describe('printing a batch end to end', () => {
    it('renders 300 DPI artwork, dispatches signed links, and books the print when the agent reports success', async () => {
      const { agent, agentId } = await station('Main printer');
      const a = await cardAt(w, 'APPROVED');
      const b = await cardAt(w, 'APPROVED');

      const res = await createJobs(agentId, [a.cardId, b.cardId], { priority: 7 });
      expect(res.status).toBe(201);
      expect(res.body).toHaveLength(2);
      expect(res.body[0]).toMatchObject({ status: 'PENDING', priority: 7, duplex: true });
      expect(await statusOf(ctx, a.cardId)).toBe('QUEUED_PRINT');

      await agent.waitForJobs(2);
      const job = agent.jobs.find((j) => j.cardId === a.cardId)!;
      expect(job.cardSerialNo).toBe(a.serial);
      expect(job.duplex).toBe(true);
      expect(job.uvUrl).toBeNull();

      // the front asset: signed link, exact CR80 size, DPI metadata, integrity hash
      const front = await fetch(job.frontUrl);
      expect(front.status).toBe(200);
      const frontPng = Buffer.from(await front.arrayBuffer());
      expect(createHash('sha256').update(frontPng).digest('hex')).toBe(job.frontSha256);
      const meta = await sharp(frontPng).metadata();
      expect([meta.width, meta.height]).toEqual([1011, 638]);
      expect(Math.round(meta.density ?? 0)).toBe(300);
      const back = await fetch(job.backUrl!);
      expect(
        createHash('sha256')
          .update(Buffer.from(await back.arrayBuffer()))
          .digest('hex'),
      ).toBe(job.backSha256);

      // links cannot be forged, retargeted or reused after expiry
      const url = new URL(job.frontUrl);
      const forged = new URL(url);
      forged.searchParams.set('sig', 'A'.repeat(43));
      expect((await fetch(forged)).status).toBe(403);
      const otherFile = new URL(url.toString().replace('front.png', 'back.png'));
      expect((await fetch(otherFile)).status).toBe(403);
      const stale = new URL(url);
      stale.searchParams.set('exp', String(Math.floor(Date.now() / 1000) - 5));
      expect((await fetch(stale)).status).toBe(403);

      expect(await jobStatus(job.jobId)).toBe('DISPATCHED');
      expect((await agent.started(job.jobId)).ok).toBe(true);
      expect(await statusOf(ctx, a.cardId)).toBe('PRINTING');
      expect(await jobStatus(job.jobId)).toBe('PRINTING');

      expect((await agent.completed(job.jobId, '04a1b2c3d4e5f6')).ok).toBe(true);
      expect((await agent.completed(job.jobId, '04a1b2c3d4e5f6')).ok).toBe(true); // duplicate ack is harmless
      const card = await ctx.prisma.idCard.findUniqueOrThrow({ where: { id: a.cardId } });
      expect(card).toMatchObject({
        status: 'PRINTED',
        rfidUid: '04A1B2C3D4E5F6',
        printedById: w.users.operator.id,
      });
      expect(await jobStatus(job.jobId)).toBe('COMPLETED');
      expect(
        await ctx.prisma.consumableLedger.count({ where: { printJobId: job.jobId } }),
      ).toBeGreaterThan(0);

      // the artwork is wiped as soon as the job is done
      expect((await fetch(job.frontUrl)).status).toBe(404);

      // the second card is untouched until its own acknowledgement
      expect(await statusOf(ctx, b.cardId)).toBe('QUEUED_PRINT');
      const audit = await ctx.prisma.auditLog.findMany({ where: { entityId: job.jobId } });
      expect(audit.map((r) => r.action)).toContain('PRINT_JOB_CREATED');
    });

    it('refuses jobs it must not accept: unapproved cards, offline agents, missing capabilities, wrong role', async () => {
      const { agent, agentId } = await station('Strict printer'); // no UV panel
      const draft = await cardAt(w, 'DRAFT');
      const rejected = await createJobs(agentId, [draft.cardId]);
      expect(rejected.status).toBe(409);
      expect(rejected.body.code).toBe('ONLY_APPROVED_PRINTABLE');

      const approved = await cardAt(w, 'APPROVED');
      const uv = await createJobs(agentId, [approved.cardId], { applyUv: true });
      expect(uv.status).toBe(422);
      expect(uv.body.code).toBe('AGENT_CAPABILITY');
      expect(await statusOf(ctx, approved.cardId)).toBe('APPROVED'); // nothing was queued

      expect(
        (await post('/print/jobs', w.tokens.hr, { cardIds: [approved.cardId], agentId })).status,
      ).toBe(403);

      agent.close();
      await new Promise((r) => setTimeout(r, 300));
      const offline = await createJobs(agentId, [approved.cardId]);
      expect(offline.status).toBe(409);
      expect(offline.body.code).toBe('PRINTER_OFFLINE');
      expect(await statusOf(ctx, approved.cardId)).toBe('APPROVED');
    });

    it('does not let one agent act on another agent’s job', async () => {
      const first = await station('Agent A');
      const second = await station('Agent B');
      const card = await cardAt(w, 'APPROVED');
      await createJobs(first.agentId, [card.cardId]);
      await first.agent.waitForJobs(1);
      const jobId = first.agent.jobs[0]!.jobId;
      expect((await second.agent.started(jobId)).error).toBe('JOB_NOT_FOUND');
      expect((await second.agent.completed(jobId)).error).toBe('JOB_NOT_FOUND');
      expect((await second.agent.emit('PRINT_JOB_COMPLETED', { jobId: 'nope' })).error).toBe(
        'INVALID_PAYLOAD',
      );
      expect(await statusOf(ctx, card.cardId)).toBe('QUEUED_PRINT');
    });

    it('keeps a printed card even when the chip UID is already assigned to another live card', async () => {
      const { agent, agentId } = await station('Chip clash');
      const first = await cardAt(w, 'APPROVED');
      const second = await cardAt(w, 'APPROVED');
      await createJobs(agentId, [first.cardId]);
      await agent.waitForJobs(1);
      await agent.started(agent.jobs[0]!.jobId);
      await agent.completed(agent.jobs[0]!.jobId, 'AABBCCDD');
      await createJobs(agentId, [second.cardId]);
      await agent.waitForJobs(2);
      await agent.started(agent.jobs[1]!.jobId);
      await agent.completed(agent.jobs[1]!.jobId, 'AABBCCDD');
      const card = await ctx.prisma.idCard.findUniqueOrThrow({ where: { id: second.cardId } });
      expect(card.status).toBe('PRINTED');
      expect(card.rfidUid).toBeNull();
      const job = await ctx.prisma.printJob.findUniqueOrThrow({
        where: { id: agent.jobs[1]!.jobId },
      });
      expect(job).toMatchObject({ status: 'COMPLETED', errorCode: 'RFID_IN_USE' });
    });
  });

  describe('completion is idempotent and self-healing', () => {
    it("books a card that was left behind when the first COMPLETED died half way, on the agent's resend", async () => {
      const { agent, agentId } = await station('Resender');
      const a = await cardAt(w, 'APPROVED');
      await createJobs(agentId, [a.cardId]);
      await agent.waitForJobs(1);
      const jobId = agent.jobs[0]!.jobId;
      await agent.started(jobId);

      // Simulate a crash after the job was claimed but before the card was booked.
      await ctx.prisma.printJob.update({
        where: { id: jobId },
        data: { status: 'COMPLETED', completedAt: new Date(), rfidUid: 'CAFE0001' },
      });
      expect(await statusOf(ctx, a.cardId)).toBe('PRINTING');

      expect((await agent.completed(jobId, 'CAFE0001')).ok).toBe(true); // the agent's outbox resend
      const card = await ctx.prisma.idCard.findUniqueOrThrow({ where: { id: a.cardId } });
      expect(card).toMatchObject({ status: 'PRINTED', rfidUid: 'CAFE0001' });

      // a further duplicate is a harmless no-op
      expect((await agent.completed(jobId, 'CAFE0001')).ok).toBe(true);
      expect(await statusOf(ctx, a.cardId)).toBe('PRINTED');
    });
  });

  describe('failures, retries and recovery', () => {
    it('re-sends a retryable failure once, then fails for good and tells the operators', async () => {
      const { agent, agentId } = await station('Jammy');
      const card = await cardAt(w, 'APPROVED');
      const created = await createJobs(agentId, [card.cardId]);
      const jobId = created.body[0].id as string;
      await agent.waitForJobs(1);

      await agent.started(jobId);
      expect((await agent.failed(jobId)).ok).toBe(true);
      expect(await statusOf(ctx, card.cardId)).toBe('QUEUED_PRINT'); // back in the queue for the retry
      await agent.waitForJobs(2); // PRINT_MAX_RETRIES=1: sent again automatically
      expect(agent.jobs[1]!.jobId).toBe(jobId);
      expect(
        (await ctx.prisma.printJob.findUniqueOrThrow({ where: { id: jobId } })).retryCount,
      ).toBe(1);

      await agent.started(jobId);
      await agent.failed(jobId);
      expect(await jobStatus(jobId)).toBe('FAILED');
      expect(await statusOf(ctx, card.cardId)).toBe('APPROVED'); // printable again
      const notice = await ctx.prisma.notification.findFirst({
        where: { dedupeKey: { startsWith: `printfail:${jobId}` } },
      });
      expect(notice).toMatchObject({ titleKey: 'notifications.printFailed.title' });

      // a failed job can be retried as a new job
      const again = await post(`/print/jobs/${jobId}/retry`, w.tokens.operator);
      expect(again.status).toBe(200);
      expect(again.body[0].id).not.toBe(jobId);
      await agent.waitForJobs(3);
      expect(agent.jobs[2]!.cardId).toBe(card.cardId);
      expect((await post(`/print/jobs/${again.body[0].id}/retry`, w.tokens.operator)).status).toBe(
        409,
      ); // not failed
    });

    it('fails a non-retryable error immediately', async () => {
      const { agent, agentId } = await station('Out of cards');
      const card = await cardAt(w, 'APPROVED');
      const created = await createJobs(agentId, [card.cardId]);
      await agent.waitForJobs(1);
      await agent.started(created.body[0].id);
      await agent.failed(created.body[0].id, false, 'OUT_OF_CARDS');
      const job = await ctx.prisma.printJob.findUniqueOrThrow({
        where: { id: created.body[0].id },
      });
      expect(job).toMatchObject({ status: 'FAILED', errorCode: 'OUT_OF_CARDS', retryCount: 0 });
      expect(await statusOf(ctx, card.cardId)).toBe('APPROVED');
    });

    it('re-sends undelivered jobs when the agent reconnects and fails jobs lost in a crash', async () => {
      const { agent, agentId, token } = await station('Reconnect');
      const queued = await cardAt(w, 'APPROVED');
      const lost = await cardAt(w, 'APPROVED');
      const r1 = await createJobs(agentId, [queued.cardId]);
      await agent.waitForJobs(1);
      const r2 = await createJobs(agentId, [lost.cardId]);
      await agent.waitForJobs(2);
      await agent.started(r2.body[0].id); // this one is "PRINTING" when the agent dies
      agent.close();
      await new Promise((r) => setTimeout(r, 300));

      const back = await FakeAgent.connect(baseUrl, agentId, token);
      open.push(back);
      await back.hello({ activeJobIds: [] }); // restarted: it knows nothing about r2
      await back.waitForJobs(2);
      const ids = back.jobs.map((j) => j.jobId);
      expect(ids).toContain(r1.body[0].id); // still pending: delivered again
      expect(ids).toContain(r2.body[0].id); // marked AGENT_RESTARTED and retried
      expect(
        (await ctx.prisma.printJob.findUniqueOrThrow({ where: { id: r2.body[0].id } })).errorCode,
      ).toBe('AGENT_RESTARTED');
    });
  });

  describe('cancelling and revoking', () => {
    it('cancels a job that has not started and refuses once it is printing', async () => {
      const { agent, agentId } = await station('Cancel');
      const a = await cardAt(w, 'APPROVED');
      const b = await cardAt(w, 'APPROVED');
      const ra = await createJobs(agentId, [a.cardId]);
      await agent.waitForJobs(1);

      const cancelled = await post(`/print/jobs/${ra.body[0].id}/cancel`, w.tokens.operator);
      expect(cancelled.status).toBe(200);
      expect(cancelled.body.status).toBe('CANCELLED');
      await agent.until(() => agent.cancelled.includes(ra.body[0].id), 5000, 'cancel event');
      expect(await statusOf(ctx, a.cardId)).toBe('APPROVED');
      expect((await agent.started(ra.body[0].id)).error).toBe('JOB_NOT_ACTIVE');

      const rb = await createJobs(agentId, [b.cardId]);
      await agent.waitForJobs(2);
      await agent.started(rb.body[0].id);
      const late = await post(`/print/jobs/${rb.body[0].id}/cancel`, w.tokens.operator);
      expect(late.status).toBe(409);
      expect(late.body.code).toBe('JOB_NOT_CANCELLABLE');
    });

    it('revokes an agent: connection closed, token dead, open jobs released', async () => {
      const { agent, agentId, token } = await station('Stolen PC');
      const card = await cardAt(w, 'APPROVED');
      const job = await createJobs(agentId, [card.cardId]);
      await agent.waitForJobs(1);

      expect(
        (await http(ctx).delete(`${API}/print/agents/${agentId}`).set(bearer(w.tokens.hr))).status,
      ).toBe(403);
      expect(
        (await http(ctx).delete(`${API}/print/agents/${agentId}`).set(bearer(w.tokens.operator)))
          .status,
      ).toBe(204);
      await agent.until(() => agent.revoked, 5000, 'AGENT_REVOKED');
      await expect(FakeAgent.connect(baseUrl, agentId, token)).rejects.toThrow('UNAUTHORIZED');
      expect(await jobStatus(job.body[0].id)).toBe('CANCELLED');
      expect(await statusOf(ctx, card.cardId)).toBe('APPROVED');
      const list = await get('/print/agents', w.tokens.operator);
      expect(list.body.some((a: { id: string }) => a.id === agentId)).toBe(false);
    });

    it('re-pairing invalidates the old token immediately', async () => {
      const { agent, agentId, token } = await station('Moved PC');
      const res = await post(`/print/agents/${agentId}/pairing-code`, w.tokens.operator);
      expect(res.status).toBe(200);
      expect(res.body.pairingCode).toMatch(/^[A-Z2-9]{4}-/);
      await agent.until(() => agent.revoked, 5000, 'disconnect on re-pair');
      await expect(FakeAgent.connect(baseUrl, agentId, token)).rejects.toThrow('UNAUTHORIZED');
    });
  });

  describe('previews and live updates', () => {
    it('serves the print-exact preview to anyone who may read the card', async () => {
      const card = await cardAt(w, 'APPROVED');
      const res = await get(`/print/render/${card.cardId}/front`, w.tokens.approver)
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('image/png');
      const meta = await sharp(res.body as Buffer).metadata();
      expect([meta.width, meta.height]).toEqual([1011, 638]);
      expect((await get(`/print/render/${card.cardId}/uv`, w.tokens.approver)).status).toBe(404); // template has no UV layer
      expect((await http(ctx).get(`${API}/print/render/${card.cardId}/front`)).status).toBe(401);
    });

    it('pushes queue, agent and progress events to signed-in browsers only', async () => {
      await expect(
        new Promise((resolve, reject) => {
          const s = io(`${baseUrl}${SOCKET_NAMESPACES.LIVE}`, {
            auth: { token: 'garbage' },
            transports: ['websocket'],
            reconnection: false,
          });
          s.once('connect', () => resolve('connected'));
          s.once('connect_error', (e) => reject(e));
        }),
      ).rejects.toThrow('UNAUTHORIZED');

      const events: string[] = [];
      const web = io(`${baseUrl}${SOCKET_NAMESPACES.LIVE}`, {
        auth: { token: w.tokens.operator },
        transports: ['websocket'],
        reconnection: false,
      });
      await new Promise<void>((resolve, reject) => {
        web.once('connect', () => resolve());
        web.once('connect_error', reject);
      });
      for (const e of Object.values(LIVE_EVENTS)) web.on(e, () => events.push(e));

      const { agent, agentId } = await station('Live');
      const card = await cardAt(w, 'APPROVED');
      await createJobs(agentId, [card.cardId]);
      await agent.waitForJobs(1);
      await agent.until(
        () => events.includes(LIVE_EVENTS.PRINT_JOB_PROGRESS),
        5000,
        'progress event',
      );
      expect(events).toContain(LIVE_EVENTS.QUEUE_UPDATED);
      expect(events).toContain(LIVE_EVENTS.AGENT_STATUS_CHANGED);
      web.close();
    });
  });
});
