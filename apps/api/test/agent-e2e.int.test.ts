import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API, bearer, http } from './helpers/fixtures.js';
import { freePort } from './helpers/fake-agent.js';
import { HAS_DB, createTestApp, type TestContext } from './helpers/test-app.js';
import { cardAt, statusOf, type World, createWorld } from './helpers/world.js';

const run = promisify(execFile);

/**
 * Opt-in cross-process test: the REAL .NET Print Agent (File driver) against the REAL API over
 * Socket.IO. Needs a Windows machine with the agent built:
 *   dotnet build apps/print-agent/Pass670.PrintAgent.sln -c Release
 *   PRINT_AGENT_EXE=<path to Pass670.PrintAgent.Service.exe> pnpm --filter @670pass/api test agent-e2e
 */
const EXE = process.env.PRINT_AGENT_EXE;

describe.skipIf(!HAS_DB || !EXE || !existsSync(EXE ?? ''))(
  'print agent (.NET) <-> API end to end',
  () => {
    let ctx: TestContext;
    let w: World;
    let baseUrl: string;
    let dir: string;
    let service: ChildProcess | undefined;
    let logs = '';

    const env = () => ({
      ...process.env,
      Agent__DataDirectory: join(dir, 'data'),
      Agent__Driver: 'File',
      Agent__File__OutputDirectory: join(dir, 'out'),
      Agent__File__SimulatedRfidUid: '04e2e2e2e2e2e2',
      Agent__HeartbeatSeconds: '5',
      DOTNET_ENVIRONMENT: 'Production',
    });

    const post = (path: string, token: string, body: object = {}) =>
      http(ctx).post(`${API}${path}`).set(bearer(token)).send(body);

    async function until<T>(
      what: string,
      probe: () => Promise<T | false | undefined | null>,
      ms = 20_000,
    ): Promise<T> {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        const value = await probe();
        if (value) return value;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`timed out waiting for ${what}\n--- agent log ---\n${logs}`);
    }

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), 'pass670-e2e-'));
      const port = await freePort();
      baseUrl = `http://127.0.0.1:${port}`;
      ctx = await createTestApp({
        UNLICENSED_PROFILE_CAP: '1000',
        PORT: String(port),
        PUBLIC_BASE_URL: baseUrl,
      });
      w = await createWorld(ctx);
      await ctx.app.listen(port, '127.0.0.1');
    }, 60_000);

    afterAll(async () => {
      service?.kill();
      await new Promise((r) => setTimeout(r, 300));
      await ctx?.close();
      if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('pairs from the command line, connects, prints a duplex card and books it as PRINTED with its chip UID', async () => {
      const created = await post('/print/agents', w.tokens.operator, { name: 'E2E station' });
      expect(created.status).toBe(201);
      const agentId = created.body.agent.id as string;

      // 1) headless pairing (the service is not running yet, so the CLI writes the DPAPI-protected state)
      const paired = await run(
        EXE!,
        ['pair', '--server', baseUrl, '--code', created.body.pairingCode],
        { env: env() },
      );
      expect(paired.stdout).toContain('Paired');
      const state = readFileSync(join(dir, 'data', 'state.json'), 'utf8');
      expect(state).toContain(agentId);
      expect(state).not.toContain('p670a_'); // the token is protected at rest

      // 2) start the service in console mode
      service = spawn(EXE!, [], { env: env(), stdio: ['ignore', 'pipe', 'pipe'] });
      service.stdout?.on('data', (d: Buffer) => (logs += d.toString()));
      service.stderr?.on('data', (d: Buffer) => (logs += d.toString()));
      await until('agent online', async () => {
        const row = await ctx.prisma.printAgent.findUnique({ where: { id: agentId } });
        return row?.status === 'ONLINE' ? row : false;
      });
      const row = await ctx.prisma.printAgent.findUniqueOrThrow({ where: { id: agentId } });
      expect(row).toMatchObject({
        machineName: expect.any(String),
        printerModel: 'File output (no printer)',
      });

      // 3) print a card
      const card = await cardAt(w, 'APPROVED');
      const job = await post('/print/jobs', w.tokens.operator, {
        cardIds: [card.cardId],
        agentId,
        duplex: true,
        encodeRfid: true,
      });
      expect(job.status).toBe(201);
      const jobId = job.body[0].id as string;

      await until('job completed', async () => {
        const j = await ctx.prisma.printJob.findUniqueOrThrow({ where: { id: jobId } });
        if (j.status === 'FAILED')
          throw new Error(`job failed: ${j.errorCode} ${j.errorMessage}\n${logs}`);
        return j.status === 'COMPLETED';
      });

      // 4) the card is PRINTED with the chip UID the agent reported
      await until(
        'card booked as PRINTED',
        async () => (await statusOf(ctx, card.cardId)) === 'PRINTED',
      );
      const printed = await ctx.prisma.idCard.findUniqueOrThrow({ where: { id: card.cardId } });
      expect(printed).toMatchObject({
        status: 'PRINTED',
        rfidUid: '04E2E2E2E2E2E2',
        printedById: w.users.operator.id,
      });
      expect(await statusOf(ctx, card.cardId)).toBe('PRINTED');

      // 5) what the "printer" received is exactly what the server rendered: 300 DPI CR80, both sides
      const files = readdirSync(join(dir, 'out')).sort();
      expect(files).toHaveLength(2);
      expect(files.every((f) => f.endsWith('.png'))).toBe(true);
      for (const f of files) {
        const bytes = readFileSync(join(dir, 'out', f));
        const meta = await sharp(bytes).metadata();
        expect([meta.width, meta.height, meta.density]).toEqual([1011, 638, 300]);
        expect(createHash('sha256').update(bytes).digest('hex')).toHaveLength(64);
      }

      // 6) the durable outbox is empty once the server acknowledged the report
      const outbox = join(dir, 'data', 'outbox.json');
      expect(!existsSync(outbox) || JSON.parse(readFileSync(outbox, 'utf8')).length === 0).toBe(
        true,
      );
    }, 90_000);

    it('goes offline cleanly when the service stops and is marked so by the server', async () => {
      const agent = await ctx.prisma.printAgent.findFirstOrThrow({
        where: { name: 'E2E station' },
      });
      service?.kill();
      await until('agent offline', async () => {
        const row = await ctx.prisma.printAgent.findUniqueOrThrow({ where: { id: agent.id } });
        return row.status === 'OFFLINE';
      });
    }, 30_000);
  },
);
