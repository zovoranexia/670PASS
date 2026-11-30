import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  API,
  STRONG_PASSWORD,
  bearer,
  createUser,
  http,
  login,
  seedBase,
} from './helpers/fixtures.js';
import { HAS_DB, createTestApp, type TestContext } from './helpers/test-app.js';

/** Runs the real CLI (src/seed/recover-admin.ts) against the test database. */
function recover(ctx: TestContext, args: string[], extraEnv: Record<string, string> = {}) {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'src/seed/recover-admin.ts', ...args],
    {
      cwd: new URL('..', import.meta.url),
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        NODE_ENV: 'test',
        DATABASE_URL: ctx.config.databaseUrl,
        MASTER_KEY: ctx.config.masterKey.toString('base64'),
        JWT_ACCESS_SECRET: 'x'.repeat(48),
        REDIS_URL: 'redis://127.0.0.1:1', // unreachable on purpose: lock-out clearing is best effort
        ...extraEnv,
      },
      timeout: 60_000,
    },
  );
  return { code: result.status, out: `${result.stdout}\n${result.stderr}` };
}

describe.skipIf(!HAS_DB)('break-glass admin recovery CLI', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp({ UNLICENSED_PROFILE_CAP: '1000' });
    await seedBase(ctx); // roles and permissions
  });
  afterAll(async () => {
    await ctx?.close();
  });

  it('sets a new password, forces its change, removes the second factor, ends sessions and is audited', async () => {
    const auditor = await createUser(ctx, ['AUDITOR']);
    const locked = await createUser(ctx, ['HR_DATA_ENTRY']);
    await ctx.prisma.user.update({
      where: { id: locked.id },
      data: { isActive: false, mfaEnabled: true, mfaSecretEncrypted: 'ciphertext' },
    });
    const session = await ctx.prisma.refreshSession.create({
      data: {
        userId: locked.id,
        familyId: locked.id,
        tokenHash: `hash-${locked.id}`,
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });

    const { code, out } = recover(ctx, [locked.username.toUpperCase(), '--reset-mfa']);
    expect(code, out).toBe(0);
    const password = /New password \(shown once\): (\S+)/.exec(out)?.[1];
    expect(password).toBeTruthy();
    expect(password).not.toBe(locked.password);

    const row = await ctx.prisma.user.findUniqueOrThrow({ where: { id: locked.id } });
    expect(row).toMatchObject({
      isActive: true,
      mustChangePassword: true,
      mfaEnabled: false,
      mfaSecretEncrypted: null,
    });
    expect(
      (await ctx.prisma.refreshSession.findUniqueOrThrow({ where: { id: session.id } })).revokedAt,
    ).not.toBeNull();

    // the old password is dead, the new one works and must be changed
    expect((await login(ctx, locked.username, locked.password)).status).toBe(401);
    const signedIn = await login(ctx, locked.username, password!);
    expect(signedIn.status).toBe(200);
    const token = signedIn.body.accessToken as string;
    expect((await http(ctx).get(`${API}/cards`).set(bearer(token))).status).toBe(403); // PASSWORD_CHANGE_REQUIRED

    // recorded in the tamper-evident chain, which still verifies
    const entry = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { entityId: locked.id, action: 'USER_UPDATED' },
      orderBy: { sequenceNo: 'desc' },
    });
    expect(entry.actorUsername).toBe('system:recovery');
    const auditorToken = (await login(ctx, auditor.username, auditor.password)).body
      .accessToken as string;
    const verify = await http(ctx).get(`${API}/audit/verify`).set(bearer(auditorToken));
    expect(verify.status, JSON.stringify(verify.body)).toBe(200);
    expect(verify.body).toMatchObject({ valid: true });
  });

  it('keeps the second factor unless --reset-mfa is given', async () => {
    const user = await createUser(ctx, ['APPROVER']);
    await ctx.prisma.user.update({
      where: { id: user.id },
      data: { mfaEnabled: true, mfaSecretEncrypted: 'ciphertext' },
    });

    const { code, out } = recover(ctx, [user.username]);
    expect(code, out).toBe(0);
    expect(await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({
      mfaEnabled: true,
      mfaSecretEncrypted: 'ciphertext',
    });
  });

  it('accepts a chosen password that meets the policy and rejects a weak one', async () => {
    const user = await createUser(ctx, ['APPROVER']);

    const weak = recover(ctx, [user.username], { RECOVER_PASSWORD: 'password' });
    expect(weak.code).toBe(1);
    expect(weak.out).toContain('does not meet the password policy');
    expect(await login(ctx, user.username, user.password)).toMatchObject({ status: 200 }); // unchanged

    const chosen = recover(ctx, [user.username], { RECOVER_PASSWORD: `${STRONG_PASSWORD}-new` });
    expect(chosen.code, chosen.out).toBe(0);
    expect((await login(ctx, user.username, `${STRONG_PASSWORD}-new`)).status).toBe(200);
  });

  it('fails clearly for an unknown user and without a user name', () => {
    const unknown = recover(ctx, ['nobody_here']);
    expect(unknown.code).toBe(1);
    expect(unknown.out).toContain('No user named');

    const usage = recover(ctx, []);
    expect(usage.code).toBe(2);
    expect(usage.out).toContain('Usage');
  });
});
