import { issueLicense } from '@670pass/license-keygen';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeFingerprint } from '../src/licensing/fingerprint.js';
import { LicenseService } from '../src/licensing/license.service.js';
import { API, accessTokenFor, bearer, createUser, http, seedBase } from './helpers/fixtures.js';
import { HAS_DB, createTestApp, type TestContext } from './helpers/test-app.js';

/** Steps share state (one current licence), so this suite is intentionally sequential. */
describe.skipIf(!HAS_DB)('offline licensing: fingerprint, upload, graceful enforcement', () => {
  let ctx: TestContext;
  let license: LicenseService;
  let adminToken: string;
  let departmentId: string;

  const issue = (overrides: Partial<Parameters<typeof issueLicense>[0]> = {}) =>
    issueLicense({
      privateKeyPem: ctx.vendor.privateKeyPem,
      keyId: ctx.vendor.keyId,
      licensedOrgName: 'Ministry of Example',
      hardwareFingerprint: computeFingerprint(ctx.machineId, 'test-salt'),
      maxActiveProfiles: 5,
      issuedAt: new Date(Date.now() - 86_400_000).toISOString(),
      slaExpiresAt: new Date(Date.now() + 365 * 86_400_000).toISOString(),
      features: ['LDAP_SYNC'],
      ...overrides,
    });

  const upload = (file: unknown, token = adminToken) =>
    http(ctx)
      .post(`${API}/license`)
      .set(bearer(token))
      .send(file as object);
  const state = async () => (await http(ctx).get(`${API}/license`).set(bearer(adminToken))).body;

  let personCounter = 0;
  const addPerson = (status: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE') =>
    ctx.prisma.person.create({
      data: {
        employeeOrMemberNo: `LIC-${++personCounter}-${Date.now()}`,
        fullName: `Licence Test ${personCounter}`,
        departmentId,
        category: 'PERMANENT_STAFF',
        status,
      },
    });

  beforeAll(async () => {
    ctx = await createTestApp();
    await seedBase(ctx);
    license = ctx.app.get(LicenseService);
    adminToken = await accessTokenFor(ctx, await createUser(ctx, ['SUPER_ADMIN']));
    departmentId = (
      await ctx.prisma.department.create({
        data: { code: `LIC-${Date.now()}`, name: 'Licensing tests' },
      })
    ).id;
  });
  afterAll(async () => {
    await ctx?.close();
  });

  it('exposes a stable 64-hex hardware fingerprint derived from machine-id + salt', async () => {
    const res = await http(ctx).get(`${API}/license/fingerprint`).set(bearer(adminToken));
    expect(res.status).toBe(200);
    expect(res.body.hardwareFingerprint).toBe(computeFingerprint(ctx.machineId, 'test-salt'));
    expect(res.body.hardwareFingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('without a licence the system runs in evaluation mode with a small profile cap', async () => {
    expect(await state()).toMatchObject({
      status: 'INVALID',
      evaluationMode: true,
      maxActiveProfiles: 2,
      bannerRequired: false,
      updatesAllowed: false,
      licensedOrgName: null,
    });
    await addPerson();
    await addPerson();
    await expect(license.assertCanActivateProfiles(1)).rejects.toMatchObject({
      code: 'LICENSE_LIMIT',
    });
  });

  it('only licence managers may upload; garbage, forgeries and wrong servers are rejected with localised errors', async () => {
    const hrToken = await accessTokenFor(ctx, await createUser(ctx, ['HR_DATA_ENTRY']));
    expect((await upload(issue(), hrToken)).status).toBe(403);

    const garbage = await upload({ hello: 'world' });
    expect(garbage.status).toBe(400);

    const file = issue();
    const forged = await upload({
      ...file,
      payload: { ...file.payload, maxActiveProfiles: 100_000 },
    });
    expect(forged.status).toBe(422);
    expect(forged.body.code).toBe('LICENSE_INVALID');

    const portugueseAdmin = await createUser(ctx, ['SUPER_ADMIN'], { language: 'pt' });
    const otherServer = await http(ctx)
      .post(`${API}/license`)
      .set(bearer(await accessTokenFor(ctx, portugueseAdmin)))
      .send(issue({ hardwareFingerprint: 'e'.repeat(64) }));
    expect(otherServer.status).toBe(422);
    expect(otherServer.body).toMatchObject({
      code: 'LICENSE_FINGERPRINT_MISMATCH',
      message: 'Esta licença foi emitida para outro servidor.',
    });
    expect(await ctx.prisma.licenseRecord.count()).toBe(0);
  });

  it('accepts a valid licence: limits, features and support period take effect', async () => {
    const res = await upload(issue());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'VALID',
      evaluationMode: false,
      licensedOrgName: 'Ministry of Example',
      maxActiveProfiles: 5,
      activeProfiles: 2,
      bannerRequired: false,
      updatesAllowed: true,
      features: ['LDAP_SYNC'],
    });
    expect(res.body.daysUntilSlaExpiry).toBeGreaterThan(360);
    await license.assertCanActivateProfiles(3); // 2 + 3 = 5 → exactly at the limit is allowed
    expect(await license.hasFeature('LDAP_SYNC')).toBe(true);
    expect(await license.hasFeature('HYBRID_PUBLIC_VERIFIER')).toBe(false);
    expect(await ctx.prisma.auditLog.count({ where: { action: 'LICENSE_UPLOADED' } })).toBe(1);
  });

  it('blocks only the creation of profiles beyond maxActiveProfiles; suspended people do not count', async () => {
    await addPerson();
    await addPerson();
    await addPerson();
    await expect(license.assertCanActivateProfiles(1)).rejects.toMatchObject({
      code: 'LICENSE_LIMIT',
      status: 403,
    });
    const blocked = await license.assertCanActivateProfiles(1).catch((e) => e);
    expect(blocked.details).toEqual({ active: 5, max: 5, evaluationMode: false });

    const victim = await ctx.prisma.person.findFirstOrThrow({ where: { status: 'ACTIVE' } });
    await ctx.prisma.person.update({ where: { id: victim.id }, data: { status: 'SUSPENDED' } });
    await license.assertCanActivateProfiles(1);
    await ctx.prisma.person.update({ where: { id: victim.id }, data: { status: 'ACTIVE' } });
  });

  it('SLA expiry never locks the system: banner on, updates off, everything else keeps working', async () => {
    const res = await upload(
      issue({
        issuedAt: new Date(Date.now() - 400 * 86_400_000).toISOString(),
        slaExpiresAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        maxActiveProfiles: 50,
      }),
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'SLA_EXPIRED_GRACE',
      evaluationMode: false,
      bannerRequired: true,
      updatesAllowed: false,
      maxActiveProfiles: 50,
      profileLimitReached: false,
    });
    expect(res.body.daysUntilSlaExpiry).toBeLessThanOrEqual(-1);
    await license.assertCanActivateProfiles(10); // still allowed to add profiles within the licensed number
    expect((await http(ctx).get(`${API}/audit`).set(bearer(adminToken))).status).toBe(200);
    expect(await ctx.prisma.licenseRecord.count({ where: { isCurrent: true } })).toBe(1); // history kept, one current
    expect(await ctx.prisma.licenseRecord.count()).toBe(2);
  });

  it('re-verifies the stored licence on every read: a tampered database row is detected', async () => {
    await ctx.prisma
      .$executeRaw`UPDATE "LicenseRecord" SET "licensePayloadJson" = jsonb_set("licensePayloadJson", '{maxActiveProfiles}', '999999') WHERE "isCurrent" = true`;
    const tampered = await state();
    expect(tampered).toMatchObject({
      status: 'INVALID',
      evaluationMode: true,
      maxActiveProfiles: 2,
      failure: 'BAD_SIGNATURE',
    });
    expect(
      (await ctx.prisma.licenseRecord.findFirstOrThrow({ where: { isCurrent: true } })).status,
    ).toBe('INVALID');
    await expect(license.assertCanActivateProfiles(1)).rejects.toMatchObject({
      code: 'LICENSE_LIMIT',
    });
  });

  it('recovers when a correct licence is uploaded again', async () => {
    const res = await upload(issue({ maxActiveProfiles: 20 }));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'VALID',
      maxActiveProfiles: 20,
      evaluationMode: false,
    });
  });
});
