import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTransport } from 'nodemailer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DashboardService } from '../src/dashboard/dashboard.service.js';
import { JOB_DISPATCHER, RecordingJobDispatcher } from '../src/jobs/job-dispatcher.js';
import { JobsService, MAINTENANCE_SCHEDULES } from '../src/jobs/jobs.service.js';
import { MaintenanceService } from '../src/jobs/maintenance.service.js';
import { MailService } from '../src/mail/mail.service.js';
import { HybridPublisher } from '../src/verification/hybrid-publisher.service.js';
import { API, accessTokenFor, bearer, createUser, http, makePerson } from './helpers/fixtures.js';
import { HAS_DB, createTestApp, type TestContext } from './helpers/test-app.js';
import { cardAt, createWorld, statusOf, type World } from './helpers/world.js';

const DAY = 86_400_000;
const isoPlus = (days: number, from = new Date()) =>
  new Date(from.getTime() + days * DAY).toISOString().slice(0, 10);

describe.skipIf(!HAS_DB)('scheduled jobs, dashboard, backup health and reports', () => {
  let ctx: TestContext;
  let w: World;
  let maintenance: MaintenanceService;
  let statusFile: string;

  beforeAll(async () => {
    statusFile = join(mkdtempSync(join(tmpdir(), 'backup-')), 'status.json');
    ctx = await createTestApp({ UNLICENSED_PROFILE_CAP: '1000', BACKUP_STATUS_FILE: statusFile });
    w = await createWorld(ctx);
    maintenance = ctx.app.get(MaintenanceService);
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const setExpiry = (cardId: string, iso: string) =>
    ctx.prisma.$executeRawUnsafe(
      `UPDATE "IdCard" SET "expiryDate" = '${iso}' WHERE id = '${cardId}'::uuid`,
    );

  describe('00:05 expiry run', () => {
    it('expires people whose contract ended (revoking their cards) and cards past their date', async () => {
      const ended = await cardAt(w, 'ISSUED');
      await ctx.prisma.person.update({
        where: { id: ended.personId },
        data: { contractEndDate: new Date(`${isoPlus(-1)}T00:00:00Z`) },
      });
      const future = await cardAt(w, 'ISSUED');
      await ctx.prisma.person.update({
        where: { id: future.personId },
        data: { contractEndDate: new Date(`${isoPlus(90)}T00:00:00Z`) },
      });
      const lapsedCard = await cardAt(w, 'ISSUED');
      await ctx.prisma
        .$executeRaw`UPDATE "IdCard" SET "expiryDate" = '2020-01-01', "issueDate" = '2019-01-01' WHERE id = ${lapsedCard.cardId}::uuid`;

      const result = await maintenance.runExpiry();
      expect(result.personsExpired).toBeGreaterThanOrEqual(1);
      expect(result.cardsExpired).toBeGreaterThanOrEqual(1);

      expect(
        (await ctx.prisma.person.findUniqueOrThrow({ where: { id: ended.personId } })).status,
      ).toBe('EXPIRED');
      expect(await statusOf(ctx, ended.cardId)).toBe('REVOKED'); // auto-revocation through the person's status
      expect(
        (await ctx.prisma.person.findUniqueOrThrow({ where: { id: future.personId } })).status,
      ).toBe('ACTIVE');
      expect(await statusOf(ctx, future.cardId)).toBe('ISSUED');
      expect(await statusOf(ctx, lapsedCard.cardId)).toBe('EXPIRED');

      const again = await maintenance.runExpiry();
      expect(again).toEqual({ personsExpired: 0, cardsExpired: 0 }); // idempotent
      const actors = (
        await ctx.prisma.auditLog.findMany({
          where: { entityId: ended.personId, action: 'PERSON_STATUS_CHANGED' },
        })
      ).map((a) => a.actorUsername);
      expect(actors).toEqual(['system:daily-job']);
    });
  });

  describe('08:00 alerts', () => {
    it('alerts at 30 / 7 / 1 days exactly once per bucket, and never for far-off or revoked cards', async () => {
      const in20 = await cardAt(w, 'ISSUED');
      const in5 = await cardAt(w, 'ISSUED');
      const tomorrow = await cardAt(w, 'ISSUED');
      const far = await cardAt(w, 'ISSUED');
      const revoked = await cardAt(w, 'ISSUED');
      await setExpiry(in20.cardId, isoPlus(20));
      await setExpiry(in5.cardId, isoPlus(5));
      await setExpiry(tomorrow.cardId, isoPlus(1));
      await setExpiry(far.cardId, isoPlus(45));
      await setExpiry(revoked.cardId, isoPlus(3));
      await http(ctx)
        .post(`${API}/cards/${revoked.cardId}/revoke`)
        .set(bearer(w.tokens.approver))
        .send({ reason: 'Not relevant' });

      const first = await maintenance.runAlerts();
      expect(first.expiryAlerts).toBeGreaterThanOrEqual(3);
      const alerts = await ctx.prisma.notification.findMany({
        where: { userId: w.users.hr.id, type: 'card.expiring' },
      });
      const byBucket = (serial: string) =>
        alerts
          .filter((a) => (a.paramsJson as { serial: string }).serial === serial)
          .map((a) => (a.paramsJson as { days: number }).days);
      expect(byBucket(in20.serial)).toEqual([30]);
      expect(byBucket(in5.serial)).toEqual([7]);
      expect(byBucket(tomorrow.serial)).toEqual([1]);
      expect(byBucket(far.serial)).toEqual([]);
      expect(byBucket(revoked.serial)).toEqual([]);

      const second = await maintenance.runAlerts(); // same day again → nothing new
      expect(second.expiryAlerts).toBe(0);
      expect(
        await ctx.prisma.notification.count({
          where: { userId: w.users.hr.id, type: 'card.expiring' },
        }),
      ).toBe(alerts.length);

      // 14 days later the 20-day card is inside the 7-day bucket → one more alert
      await maintenance.runAlerts(new Date(Date.now() + 14 * DAY));
      const later = await ctx.prisma.notification.findMany({
        where: { userId: w.users.hr.id, type: 'card.expiring' },
      });
      expect(
        later
          .filter((a) => (a.paramsJson as { serial: string }).serial === in20.serial)
          .map((a) => (a.paramsJson as { days: number }).days)
          .sort((a, b) => a - b),
      ).toEqual([7, 30]);
    });

    it('goes only to people who can act on it (card:reprint / consumable:manage)', async () => {
      const card = await cardAt(w, 'ISSUED');
      await setExpiry(card.cardId, isoPlus(2));
      await maintenance.runAlerts();
      for (const role of ['verifier', 'approver', 'auditor'] as const) {
        expect(
          await ctx.prisma.notification.count({
            where: { userId: w.users[role].id, type: 'card.expiring' },
          }),
          role,
        ).toBe(0);
      }
      expect(
        await ctx.prisma.notification.count({
          where: { userId: w.users.admin.id, type: 'card.expiring' },
        }),
      ).toBeGreaterThan(0);
    });

    it('e-mails a digest in each recipient’s own language when SMTP is configured', async () => {
      const tetHr = await createUser(ctx, ['HR_DATA_ENTRY'], { language: 'tet' });
      const ptHr = await createUser(ctx, ['HR_DATA_ENTRY'], { language: 'pt' });
      const card = await cardAt(w, 'ISSUED');
      await setExpiry(card.cardId, isoPlus(4));
      await ctx.prisma.consumableStock.updateMany({ data: { quantity: 1, lowStockThreshold: 10 } });

      const mail = ctx.app.get(MailService);
      expect(mail.enabled).toBe(false); // no SMTP_URL in tests → digest silently skipped
      expect((await maintenance.runAlerts()).digestsSent).toBe(0);

      const sent: Array<{ to: string; subject: string; text: string }> = [];
      const stub = createTransport({ jsonTransport: true });
      mail.transport = {
        sendMail: (async (options: { to: string; subject: string; text: string }) => {
          sent.push({ to: options.to, subject: options.subject, text: options.text });
          return stub.sendMail(options);
        }) as never,
      };
      await ctx.prisma.notification.deleteMany({}); // allow fresh alerts (not required for the digest, which lists all)
      const result = await maintenance.runAlerts();
      expect(result.digestsSent).toBe(sent.length);
      const toTet = sent.find((m) => m.to === tetHr.email)!;
      const toPt = sent.find((m) => m.to === ptHr.email)!;
      expect(toTet.text).toContain("Karta ne'ebé besik remata");
      expect(toPt.text).toContain('Cartões a expirar em breve');
      expect(toPt.subject).toMatch(/resumo diário/);
      expect(toTet.subject).toMatch(/rezumu loroloron/);
      expect(toPt.text).toContain(card.serial);
      expect(sent.find((m) => m.to === w.users.verifier.email)).toBeUndefined();
      // a user who can only manage stock gets just the stock section
      const stockOnly = sent.find((m) => m.to === w.users.operator.email)!;
      expect(stockOnly.text).toContain('Low consumable stock');
      expect(stockOnly.text).not.toContain('Cards expiring soon');

      mail.transport = {
        sendMail: (async () => {
          throw new Error('SMTP down');
        }) as never,
      };
      expect((await maintenance.runAlerts()).digestsSent).toBe(0); // a mail outage never fails the job
      mail.transport = null;
    });
  });

  describe('scheduler wiring', () => {
    it('registers the two maintenance schedules in Asia/Dili time, idempotently', async () => {
      const dispatcher = ctx.app.get<RecordingJobDispatcher>(JOB_DISPATCHER);
      dispatcher.clear();
      const jobs = ctx.app.get(JobsService);
      await jobs.registerSchedules();
      await jobs.registerSchedules();
      expect(
        [...dispatcher.schedules.values()].map((s) => [
          s.scheduleId,
          s.name,
          s.options.cron,
          s.options.timezone,
          s.data,
        ]),
      ).toEqual([
        [
          MAINTENANCE_SCHEDULES.expiry.id,
          'maintenance',
          '5 0 * * *',
          'Asia/Dili',
          { task: 'expiry' },
        ],
        [
          MAINTENANCE_SCHEDULES.alerts.id,
          'maintenance',
          '0 8 * * *',
          'Asia/Dili',
          { task: 'alerts' },
        ],
      ]);
    });

    it('routes job payloads to the right work and validates them', async () => {
      const jobs = ctx.app.get(JobsService);
      expect(await jobs.process('maintenance', { task: 'expiry' })).toMatchObject({
        personsExpired: expect.any(Number),
      });
      expect(await jobs.process('maintenance', { task: 'alerts' })).toMatchObject({
        expiryAlerts: expect.any(Number),
      });
      await expect(jobs.process('maintenance', { task: 'format-disk' })).rejects.toThrow();
      await expect(jobs.process('hybrid-push', { cardId: 'nope' })).rejects.toThrow();
    });

    it('hybrid-push jobs retry on transient failures and stop on permanent ones', async () => {
      await ctx.prisma.systemSettings.update({
        where: { id: 1 },
        data: {
          verificationMode: 'HYBRID_PUBLIC',
          hybridPublicEndpoint: 'https://verify.example.org',
          hybridApiKeyEncrypted: 'v1.x.y.z',
        },
      });
      const jobs = ctx.app.get(JobsService);
      const publisher = ctx.app.get(HybridPublisher);
      publisher.push = async () => ({ ok: false, retry: true, reason: 'HTTP_503' });
      await expect(
        jobs.process('hybrid-push', { cardId: '3f2b8c1e-5a47-4d9b-8e21-0c6f7a9d1b34' }),
      ).rejects.toThrow(/HTTP_503/); // BullMQ retries
      publisher.push = async () => ({ ok: false, retry: false, reason: 'HTTP_401' });
      await expect(
        jobs.process('hybrid-push', { cardId: '3f2b8c1e-5a47-4d9b-8e21-0c6f7a9d1b34' }),
      ).resolves.toMatchObject({ ok: false }); // give up quietly
      await ctx.prisma.systemSettings.update({
        where: { id: 1 },
        data: {
          verificationMode: 'LAN_ONLY',
          hybridPublicEndpoint: null,
          hybridApiKeyEncrypted: null,
        },
      });
    });
  });

  describe('dashboard', () => {
    it('summarises KPIs and trims what each role may see', async () => {
      const dept = w.departmentId;
      await makePerson(ctx, dept);
      await cardAt(w, 'PENDING');
      await cardAt(w, 'APPROVED');
      const soon = await cardAt(w, 'ISSUED');
      await setExpiry(soon.cardId, isoPlus(10));
      await ctx.prisma.consumableStock.updateMany({ data: { quantity: 1, lowStockThreshold: 5 } });
      await ctx.prisma.printAgent.create({
        data: { name: 'Front desk', status: 'ONLINE', lastHeartbeatAt: new Date() },
      });
      await ctx.prisma.printAgent.create({
        data: {
          name: 'Stale',
          status: 'ONLINE',
          lastHeartbeatAt: new Date(Date.now() - 10 * 60_000),
        },
      });

      const admin = await http(ctx).get(`${API}/dashboard/summary`).set(bearer(w.tokens.admin));
      expect(admin.status).toBe(200);
      const k = admin.body.kpi;
      expect(k.pendingApprovals).toBeGreaterThanOrEqual(1);
      expect(k.printQueue).toBeGreaterThanOrEqual(1);
      expect(k.expiring30).toBeGreaterThanOrEqual(1);
      expect(k.lowStock).toBeGreaterThanOrEqual(1);
      expect(k.activeCards).toBeGreaterThanOrEqual(1);
      expect(k.agentsOnline).toBe(1); // the one with a stale heartbeat does not count
      expect(k.agentsTotal).toBe(2);
      expect(admin.body.license).toMatchObject({ status: 'INVALID', evaluationMode: true });
      expect(admin.body.backup).not.toBeNull();

      const hr = await http(ctx).get(`${API}/dashboard/summary`).set(bearer(w.tokens.hr));
      expect(hr.body.backup).toBeNull();
      expect(hr.body.license).toBeNull();
      expect(
        (await http(ctx).get(`${API}/dashboard/summary`).set(bearer(w.tokens.verifier))).status,
      ).toBe(403);
    });

    it('reads the backup status file written by the backup script', async () => {
      const svc = ctx.app.get(DashboardService);
      expect(await svc.backupHealth()).toMatchObject({ status: 'unknown', lastBackupAt: null });

      const now = new Date();
      writeFileSync(
        statusFile,
        JSON.stringify({
          status: 'ok',
          timestamp: new Date(now.getTime() - 3_600_000).toISOString(),
          sizeBytes: 5_242_880,
          integrity: 'verified',
          file: 'x.enc',
        }),
      );
      expect(await svc.backupHealth(now)).toMatchObject({
        status: 'ok',
        sizeBytes: 5_242_880,
        integrity: 'verified',
        stale: false,
      });

      writeFileSync(
        statusFile,
        JSON.stringify({
          status: 'ok',
          timestamp: new Date(now.getTime() - 40 * 3_600_000).toISOString(),
        }),
      );
      expect((await svc.backupHealth(now)).stale).toBe(true);

      writeFileSync(
        statusFile,
        JSON.stringify({
          status: 'failed',
          timestamp: now.toISOString(),
          message: 'pg_dump exit 1',
        }),
      );
      expect(await svc.backupHealth(now)).toMatchObject({
        status: 'failed',
        message: 'pg_dump exit 1',
      });

      writeFileSync(statusFile, '{ not json');
      expect((await svc.backupHealth(now)).status).toBe('unknown');
      writeFileSync(statusFile, JSON.stringify({ status: 'ok', timestamp: 'yesterday' }));
      expect((await svc.backupHealth(now)).status).toBe('unknown'); // schema-invalid is not trusted
    });
  });

  describe('CSV reports', () => {
    it('exports issued cards with localised headers, BOM and formula-injection protection', async () => {
      const evil = await makePerson(ctx, w.departmentId, {
        fullName: '=HYPERLINK("http://evil.example","click")',
      });
      const card = await cardAt(w, 'ISSUED', { personId: evil.id });
      const pt = await createUser(ctx, ['AUDITOR'], { language: 'pt' });
      const res = await http(ctx)
        .get(`${API}/reports/issued-cards`)
        .set(bearer(await accessTokenFor(ctx, pt)))
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks).toString('utf8')));
        });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(res.headers['content-disposition']).toMatch(
        /attachment; filename="670pass-issued-cards-\d{4}-\d{2}-\d{2}\.csv"/,
      );
      expect(res.headers['cache-control']).toBe('no-store');
      const csv = res.body as unknown as string;
      expect(csv.startsWith('﻿')).toBe(true);
      const [header, ...rows] = csv.slice(1).trim().split('\r\n');
      expect(header).toContain('Nome completo');
      expect(header).toContain('N.º de série do cartão');
      const line = rows.find((r) => r.includes(card.serial))!;
      expect(line).toContain('Entregue');
      expect(line).toContain("'=HYPERLINK"); // neutralised
      expect(line).not.toMatch(/(^|,)=HYPERLINK/);
      expect(
        await ctx.prisma.auditLog.count({
          where: { action: 'REPORT_EXPORTED', entityId: 'issued-cards', actorUserId: pt.id },
        }),
      ).toBe(1);
    });

    it('supports date ranges and every report kind, and enforces permissions', async () => {
      const get = (kind: string, query = '', role: keyof World['tokens'] = 'auditor') =>
        http(ctx).get(`${API}/reports/${kind}${query}`).set(bearer(w.tokens[role]));
      for (const kind of ['issued-cards', 'reprint-log', 'consumable-usage', 'audit-trail']) {
        const res = await get(kind);
        expect(res.status, kind).toBe(200);
        expect(Number(res.headers['x-row-count'])).toBeGreaterThanOrEqual(0);
      }
      const future = await get('issued-cards', `?from=${isoPlus(30)}`);
      expect(future.headers['x-row-count']).toBe('0');
      const all = await get('issued-cards', `?from=${isoPlus(-1)}&to=${isoPlus(1)}`);
      expect(Number(all.headers['x-row-count'])).toBeGreaterThan(0);
      expect((await get('issued-cards', `?from=${isoPlus(5)}&to=${isoPlus(1)}`)).status).toBe(400);
      expect((await get('issued-cards', '?from=31-12-2026')).status).toBe(400);
      expect((await get('secret-data')).status).toBe(400);
      expect((await get('issued-cards', '', 'hr')).status).toBe(403);
      expect((await get('audit-trail', '', 'operator')).status).toBe(403);
    });

    it('lists reprints with the reason and the replaced serial', async () => {
      const old = await cardAt(w, 'ISSUED');
      const re = await http(ctx)
        .post(`${API}/cards/reprint`)
        .set(bearer(w.tokens.hr))
        .send({ previousCardId: old.cardId, reason: 'DAMAGED' });
      const res = await http(ctx)
        .get(`${API}/reports/reprint-log`)
        .set(bearer(w.tokens.auditor))
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks).toString('utf8')));
        });
      const line = (res.body as unknown as string)
        .split('\r\n')
        .find((l) => l.includes(re.body.cardSerialNo))!;
      expect(line).toContain(old.serial);
      expect(line).toContain('Damaged');
    });
  });
});
