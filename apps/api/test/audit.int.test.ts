import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditService } from '../src/audit/audit.service.js';
import { API, accessTokenFor, bearer, createUser, http, seedBase } from './helpers/fixtures.js';
import { createIsolatedDatabase, type IsolatedDatabase } from './helpers/isolated-db.js';
import { HAS_DB, createTestApp, type TestContext } from './helpers/test-app.js';

describe.skipIf(!HAS_DB)('immutable hash-chained audit log (PostgreSQL)', () => {
  let ctx: TestContext;
  let audit: AuditService;
  let db: IsolatedDatabase;

  // These tests deliberately damage the chain, so they get a private database.
  beforeAll(async () => {
    db = await createIsolatedDatabase();
    process.env.TEST_DATABASE_ADMIN_URL = db.url;
    ctx = await createTestApp({ DATABASE_URL: db.url });
    await seedBase(ctx);
    audit = ctx.app.get(AuditService);
  });
  afterAll(async () => {
    await ctx?.close();
    await db?.drop();
  });

  const verify = () => audit.verifyChain();

  it('records gapless, linked entries even under 30 concurrent writers', async () => {
    await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        audit.record({
          action: 'REPORT_EXPORTED',
          entityType: 'Concurrency',
          entityId: String(i),
          after: { i },
        }),
      ),
    );
    const rows = await ctx.prisma.auditLog.findMany({ orderBy: { sequenceNo: 'asc' } });
    rows.forEach((row, index) => expect(row.sequenceNo).toBe(BigInt(index + 1)));
    rows.slice(1).forEach((row, index) => expect(row.prevHash).toBe(rows[index]!.recordHash));
    expect(rows[0]!.prevHash).toBe('0'.repeat(64));
    expect(await verify()).toMatchObject({
      valid: true,
      count: rows.length,
      lastHash: rows.at(-1)!.recordHash,
    });
  });

  it('is atomic with the business change: a rolled-back transaction leaves no audit entry', async () => {
    const before = await ctx.prisma.auditLog.count();
    await expect(
      ctx.prisma.$transaction(async (tx) => {
        await audit.record(
          { action: 'SETTINGS_UPDATED', entityType: 'Rollback', after: { x: 1 } },
          tx,
        );
        throw new Error('business logic failed');
      }),
    ).rejects.toThrow('business logic failed');
    expect(await ctx.prisma.auditLog.count()).toBe(before);
    expect((await verify()).valid).toBe(true);
  });

  it('stores actor, IP, user agent and before/after snapshots', async () => {
    await audit.record({
      action: 'CARD_APPROVED',
      entityType: 'IdCard',
      entityId: 'abc',
      actor: { userId: null, username: 'alice' },
      ctx: { ip: '10.1.2.3', userAgent: 'Mozilla/5.0' },
      before: { status: 'PENDING_APPROVAL' },
      after: { status: 'APPROVED', at: new Date('2026-12-01T01:00:00Z') },
    });
    const row = await ctx.prisma.auditLog.findFirstOrThrow({ where: { entityId: 'abc' } });
    expect(row).toMatchObject({
      actorUsername: 'alice',
      actorIp: '10.1.2.3',
      userAgent: 'Mozilla/5.0',
    });
    expect(row.beforeJson).toEqual({ status: 'PENDING_APPROVAL' });
    expect(row.afterJson).toEqual({ status: 'APPROVED', at: '2026-12-01T01:00:00.000Z' });
    expect(row.recordHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('the database itself refuses UPDATE, DELETE and TRUNCATE (even for the table owner)', async () => {
    await expect(ctx.prisma.$executeRaw`UPDATE "AuditLog" SET "entityType" = 'x'`).rejects.toThrow(
      /append-only/,
    );
    await expect(ctx.prisma.$executeRaw`DELETE FROM "AuditLog"`).rejects.toThrow(/append-only/);
    await expect(ctx.prisma.$executeRaw`TRUNCATE "AuditLog"`).rejects.toThrow(/append-only/);
    await expect(
      ctx.prisma
        .$executeRaw`INSERT INTO "AuditLog"(id,"sequenceNo",action,"entityType","prevHash","recordHash","createdAt") VALUES (gen_random_uuid(), 999999, 'AUTH_LOGIN', 'x', 'bad', 'bad', now())`,
    ).rejects.toThrow(/check constraint/);
    expect((await verify()).valid).toBe(true);
  });

  it('detects tampering by a privileged attacker who disables the triggers (edit, then deletion)', async () => {
    const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_ADMIN_URL });
    await admin.connect();
    try {
      const target = await ctx.prisma.auditLog.findFirstOrThrow({ where: { sequenceNo: 5n } });

      await admin.query('ALTER TABLE "AuditLog" DISABLE TRIGGER audit_log_no_update_delete');
      await admin.query(`UPDATE "AuditLog" SET "entityType" = 'TAMPERED' WHERE "sequenceNo" = 5`);
      await admin.query('ALTER TABLE "AuditLog" ENABLE TRIGGER audit_log_no_update_delete');

      expect(await verify()).toMatchObject({
        valid: false,
        count: 4,
        brokenAt: { sequenceNo: '5', reason: 'RECORD_HASH_MISMATCH' },
      });

      // Edit reverted, but the attacker now deletes record 7 → the gap is exposed.
      await admin.query('ALTER TABLE "AuditLog" DISABLE TRIGGER audit_log_no_update_delete');
      await admin.query(`UPDATE "AuditLog" SET "entityType" = $1 WHERE "sequenceNo" = 5`, [
        target.entityType,
      ]);
      await admin.query(`DELETE FROM "AuditLog" WHERE "sequenceNo" = 7`);
      await admin.query('ALTER TABLE "AuditLog" ENABLE TRIGGER audit_log_no_update_delete');
      expect(await verify()).toMatchObject({
        valid: false,
        brokenAt: { sequenceNo: '8', reason: 'SEQUENCE_GAP' },
      });
    } finally {
      await admin.end();
    }
  });

  it('exposes list + verify to auditors only, with filters and pagination', async () => {
    // (the previous test left record 7 deleted in this private database)
    const auditor = await createUser(ctx, ['AUDITOR']);
    const token = await accessTokenFor(ctx, auditor);
    const page = await http(ctx)
      .get(`${API}/audit?pageSize=5&action=REPORT_EXPORTED&sortDir=asc`)
      .set(bearer(token));
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ page: 1, pageSize: 5 });
    expect(page.body.items).toHaveLength(5);
    expect(page.body.items.every((i: { action: string }) => i.action === 'REPORT_EXPORTED')).toBe(
      true,
    );
    expect(typeof page.body.items[0].sequenceNo).toBe('string'); // bigint-safe JSON

    const verifyRes = await http(ctx).get(`${API}/audit/verify`).set(bearer(token));
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.valid).toBe(false); // the earlier test deleted record 7 for good
    expect(verifyRes.body.brokenAt).toEqual({ sequenceNo: '8', reason: 'SEQUENCE_GAP' });

    const bad = await http(ctx).get(`${API}/audit?action=NOT_AN_ACTION`).set(bearer(token));
    expect(bad.status).toBe(400);
  });
});
