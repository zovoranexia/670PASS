import { decryptString, deriveKeys } from '../src/common/crypto/aes-gcm.js';
import { CryptoContext } from '../src/common/crypto/contexts.js';
import { ed25519Sign, ed25519Verify } from '../src/common/crypto/ed25519.js';
import {
  designDocumentSchema,
  PERMISSION_VALUES,
  ROLE_PERMISSIONS,
  SYSTEM_ROLE_VALUES,
} from '@670pass/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditChainWriter } from '../src/audit/audit-writer.js';
import { runSeed } from '../src/seed/seed.js';
import { API, STRONG_PASSWORD, http, login } from './helpers/fixtures.js';
import { createIsolatedDatabase, type IsolatedDatabase } from './helpers/isolated-db.js';
import { HAS_DB, createTestApp, type TestContext } from './helpers/test-app.js';

describe.skipIf(!HAS_DB)('database seed (roles, admin, templates, keys)', () => {
  let ctx: TestContext;
  let db: IsolatedDatabase;

  beforeAll(async () => {
    db = await createIsolatedDatabase(); // a pristine database: the seed must work from nothing
    ctx = await createTestApp({ DATABASE_URL: db.url });
  });
  afterAll(async () => {
    await ctx?.close();
    await db?.drop();
  });

  it('bootstraps everything on an empty database and prints a generated admin password once', async () => {
    const result = await runSeed(ctx.prisma, {
      masterKey: ctx.config.masterKey,
      orgName: 'Test Organisation',
      orgShortName: 'TORG',
      idPrefix: 'torg',
    });
    expect(result).toMatchObject({
      permissions: PERMISSION_VALUES.length,
      roles: 6,
      adminCreated: true,
      signingKeyCreated: true,
      templatesCreated: 5,
      consumablesCreated: 5,
    });
    expect(result.generatedAdminPassword).toMatch(/^[\x21-\x7e]{20}$/);
    expect(ctx.prisma).toBeDefined();
  });

  it('seeds the six built-in roles with exactly the shipped permission matrix', async () => {
    const roles = await ctx.prisma.role.findMany({
      include: { permissions: { include: { permission: true } } },
    });
    expect(roles.map((r) => r.name).sort()).toEqual([...SYSTEM_ROLE_VALUES].sort());
    for (const role of roles) {
      expect(role.isSystem).toBe(true);
      expect(role.permissions.map((p) => p.permission.code).sort()).toEqual(
        [...ROLE_PERMISSIONS[role.name as keyof typeof ROLE_PERMISSIONS]].sort(),
      );
    }
    expect(roles.find((r) => r.name === 'APPROVER')?.displayName).toBe('Approver');
  });

  it('creates white-label settings with sane defaults (English, Asia/Dili, strict maker-checker)', async () => {
    const settings = await ctx.prisma.systemSettings.findUniqueOrThrow({ where: { id: 1 } });
    expect(settings).toMatchObject({
      orgName: 'Test Organisation',
      orgShortName: 'TORG',
      idNumberPrefix: 'TORG',
      idNumberFormat: '{PREFIX}-{YYYY}-{SEQ:6}',
      defaultLanguage: 'en',
      timezone: 'Asia/Dili',
      verificationMode: 'LAN_ONLY',
      enforceStrictMakerChecker: true,
      primaryColor: '#0B4F5C',
    });
  });

  it('creates a super admin that must change the bootstrap password, hashed with Argon2id', async () => {
    const admin = await ctx.prisma.user.findUniqueOrThrow({
      where: { username: 'admin' },
      include: { roles: { include: { role: true } } },
    });
    expect(admin.roles.map((r) => r.role.name)).toEqual(['SUPER_ADMIN']);
    expect(admin.mustChangePassword).toBe(true);
    expect(admin.passwordHash.startsWith('$argon2id$')).toBe(true);
    expect(admin.language).toBe('en');
  });

  it('ships five valid CR80 sample templates, one default per category (portrait for visitors)', async () => {
    const templates = await ctx.prisma.cardTemplate.findMany({ orderBy: { name: 'asc' } });
    expect(templates).toHaveLength(5);
    expect(templates.map((t) => t.category).sort()).toEqual([
      'CONTRACT',
      'MEMBER',
      'PERMANENT_STAFF',
      'VIP',
      'VISITOR',
    ]);
    for (const t of templates) {
      expect(t.isDefault).toBe(true);
      expect(t.dpi).toBe(300);
      const front = designDocumentSchema.parse(t.frontDesignJson);
      const back = designDocumentSchema.parse(t.backDesignJson);
      const types = (doc: typeof front) => new Set(doc.layers.map((l) => l.type));
      expect(types(front)).toContain('photo');
      expect(types(front)).toContain('text');
      expect(types(back)).toContain('qr');
      expect(types(back)).toContain('barcode');
      // every layer lies inside the trimmed card
      for (const layer of [...front.layers, ...back.layers]) {
        expect(layer.xMm).toBeGreaterThanOrEqual(0);
        expect(layer.yMm).toBeGreaterThanOrEqual(0);
        expect(layer.xMm + layer.widthMm).toBeLessThanOrEqual(t.widthMm + 0.01);
        expect(layer.yMm + layer.heightMm).toBeLessThanOrEqual(t.heightMm + 0.01);
      }
    }
    const visitor = templates.find((t) => t.category === 'VISITOR')!;
    expect(visitor).toMatchObject({ orientation: 'PORTRAIT', widthMm: 53.98, heightMm: 85.6 });
    expect(templates.find((t) => t.category === 'MEMBER')).toMatchObject({
      orientation: 'LANDSCAPE',
      widthMm: 85.6,
      heightMm: 53.98,
    });
  });

  it('the database refuses a second default template for a category', async () => {
    const existing = await ctx.prisma.cardTemplate.findFirstOrThrow({
      where: { category: 'MEMBER' },
    });
    await expect(
      ctx.prisma.cardTemplate.create({
        data: {
          name: 'Another member default',
          category: 'MEMBER',
          isDefault: true,
          frontDesignJson: existing.frontDesignJson!,
          backDesignJson: existing.backDesignJson!,
        },
      }),
    ).rejects.toThrow();
    await ctx.prisma.cardTemplate.create({
      data: {
        name: 'Non-default member',
        category: 'MEMBER',
        isDefault: false,
        frontDesignJson: existing.frontDesignJson!,
        backDesignJson: existing.backDesignJson!,
      },
    });
  });

  it('stores the QR signing key encrypted at rest and it signs/verifies', async () => {
    const key = await ctx.prisma.signingKey.findFirstOrThrow({ where: { isActive: true } });
    expect(key.id).toBe('k1');
    expect(key.privateKeyEncrypted).toMatch(/^v1\./);
    expect(key.privateKeyEncrypted).not.toContain('PRIVATE KEY');
    const privatePem = decryptString(
      key.privateKeyEncrypted,
      deriveKeys(ctx.config.masterKey).fieldKey,
      CryptoContext.signingKeyPrivate,
    );
    const message = new TextEncoder().encode('offline qr payload');
    expect(ed25519Verify(key.publicKeyPem, message, ed25519Sign(privatePem, message))).toBe(true);
    expect(() =>
      decryptString(
        key.privateKeyEncrypted,
        deriveKeys(ctx.config.masterKey).fieldKey,
        CryptoContext.userMfaSecret,
      ),
    ).toThrow();
  });

  it('seeds consumables with zero stock and low-stock thresholds', async () => {
    const stock = await ctx.prisma.consumableStock.findMany();
    expect(stock).toHaveLength(5);
    expect(stock.every((s) => s.quantity === 0)).toBe(true);
    expect(stock.find((s) => s.type === 'BLANK_CARD')).toMatchObject({
      lowStockThreshold: 100,
      consumptionPerCard: 1,
    });
  });

  it('wrote its own changes into a valid audit chain', async () => {
    const actions = (await ctx.prisma.auditLog.findMany({ orderBy: { sequenceNo: 'asc' } })).map(
      (a) => a.action,
    );
    expect(actions[0]).toBe('SETTINGS_UPDATED');
    expect(actions).toContain('USER_CREATED');
    expect(actions.filter((a) => a === 'TEMPLATE_CREATED')).toHaveLength(5);
    const verification = await new AuditChainWriter().verify(ctx.prisma);
    expect(verification).toMatchObject({ valid: true, count: actions.length });
  });

  it('is idempotent: re-running changes nothing and creates no second admin or password', async () => {
    const before = {
      users: await ctx.prisma.user.count(),
      templates: await ctx.prisma.cardTemplate.count(),
      audit: await ctx.prisma.auditLog.count(),
      rolePerms: await ctx.prisma.rolePermission.count(),
    };
    const again = await runSeed(ctx.prisma, {
      masterKey: ctx.config.masterKey,
      orgName: 'Changed Name',
    });
    expect(again).toMatchObject({
      adminCreated: false,
      signingKeyCreated: false,
      templatesCreated: 0,
      consumablesCreated: 0,
    });
    expect(again.generatedAdminPassword).toBeUndefined();
    expect(await ctx.prisma.user.count()).toBe(before.users);
    expect(await ctx.prisma.cardTemplate.count()).toBe(before.templates);
    expect(await ctx.prisma.auditLog.count()).toBe(before.audit);
    expect(await ctx.prisma.rolePermission.count()).toBe(before.rolePerms);
    expect((await ctx.prisma.systemSettings.findUniqueOrThrow({ where: { id: 1 } })).orgName).toBe(
      'Test Organisation',
    ); // never overwritten
  });

  it('re-sync restores role permissions that were altered by hand', async () => {
    const role = await ctx.prisma.role.findUniqueOrThrow({ where: { name: 'HR_DATA_ENTRY' } });
    await ctx.prisma.rolePermission.deleteMany({ where: { roleId: role.id } });
    await runSeed(ctx.prisma, { masterKey: ctx.config.masterKey });
    expect(await ctx.prisma.rolePermission.count({ where: { roleId: role.id } })).toBe(
      ROLE_PERMISSIONS.HR_DATA_ENTRY.length,
    );
  });

  it('honours an explicit admin password and enforces the password policy', async () => {
    const fresh = await createIsolatedDatabase();
    const freshCtx = await createTestApp({ DATABASE_URL: fresh.url });
    try {
      await expect(
        runSeed(freshCtx.prisma, { masterKey: freshCtx.config.masterKey, adminPassword: 'weak' }),
      ).rejects.toThrow(/password policy/);
      const result = await runSeed(freshCtx.prisma, {
        masterKey: freshCtx.config.masterKey,
        adminUsername: 'root',
        adminEmail: 'root@example.test',
        adminPassword: STRONG_PASSWORD,
      });
      expect(result.adminCreated).toBe(true);
      expect(result.generatedAdminPassword).toBeUndefined(); // never echo a password the operator chose
      const res = await login(freshCtx, 'root', STRONG_PASSWORD);
      expect(res.status).toBe(200);
      expect(res.body.user).toMatchObject({ roles: ['SUPER_ADMIN'], mustChangePassword: true });
      expect(res.body.user.permissions).toHaveLength(PERMISSION_VALUES.length);
      expect(
        (
          await http(freshCtx)
            .get(`${API}/license`)
            .set({ Authorization: `Bearer ${res.body.accessToken}` })
        ).status,
      ).toBe(403); // must change password first
    } finally {
      await freshCtx.close();
      await fresh.drop();
    }
  });
});
