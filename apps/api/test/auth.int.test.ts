import * as OTPAuth from 'otpauth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/common/crypto/aes-gcm.js';
import {
  API,
  accessTokenFor,
  bearer,
  createUser,
  http,
  login,
  refreshCookie,
  seedBase,
} from './helpers/fixtures.js';
import { HAS_DB, createTestApp, type TestContext } from './helpers/test-app.js';

describe.skipIf(!HAS_DB)('authentication, sessions and RBAC (HTTP + PostgreSQL)', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
    await seedBase(ctx);
  });
  afterAll(async () => {
    await ctx?.close();
  });

  describe('login', () => {
    it('returns an access token + user, and an HttpOnly SameSite=Strict refresh cookie', async () => {
      const user = await createUser(ctx, ['HR_DATA_ENTRY']);
      const res = await login(ctx, user.username, user.password);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        expiresIn: 900,
        user: { username: user.username, roles: ['HR_DATA_ENTRY'], mfaEnabled: false },
      });
      expect(res.body.accessToken.split('.')).toHaveLength(3);
      expect(res.body.user.permissions).toContain('person:create');
      expect(res.body.user.permissions).not.toContain('card:approve');
      expect(res.body.user).not.toHaveProperty('passwordHash');

      const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
        c.startsWith('pass670_rt='),
      )!;
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Strict/i);
      expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
      expect(res.body.refreshToken).toBeUndefined(); // refresh token never appears in the JSON body

      const row = await ctx.prisma.refreshSession.findFirstOrThrow({ where: { userId: user.id } });
      expect(row.tokenHash).toBe(sha256Hex(refreshCookie(res)!)); // only the hash is stored
      expect(refreshCookie(res)).not.toBe(row.tokenHash);
    });

    it('accepts email as the identifier (case-insensitive) and rejects bad credentials identically', async () => {
      const user = await createUser(ctx, ['AUDITOR']);
      expect((await login(ctx, user.email.toUpperCase(), user.password)).status).toBe(200);

      const wrongPassword = await login(ctx, user.username, 'Wrong-Password-1!');
      const unknownUser = await login(ctx, 'nobody_here', 'Wrong-Password-1!');
      expect(wrongPassword.status).toBe(401);
      expect(unknownUser.status).toBe(401);
      expect(unknownUser.body).toEqual(wrongPassword.body); // no user enumeration
      expect(wrongPassword.body).toMatchObject({ code: 'INVALID_CREDENTIALS' });
    });

    it('rejects deactivated accounts and malformed bodies', async () => {
      const inactive = await createUser(ctx, ['AUDITOR'], { isActive: false });
      expect((await login(ctx, inactive.username, inactive.password)).status).toBe(401);
      const bad = await http(ctx).post(`${API}/auth/login`).send({});
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe('VALIDATION_FAILED');
      expect(bad.body.details.map((d: { path: string }) => d.path).sort()).toEqual([
        'password',
        'username',
      ]);
    });

    it('localises errors by user preference → Accept-Language (en / tet / pt / id)', async () => {
      const expected: Record<string, string> = {
        en: 'Invalid username or password.',
        tet: "Naran uza-na'in ka liafuan-pase sala.",
        pt: 'Nome de utilizador ou palavra-passe inválidos.',
        id: 'Nama pengguna atau kata sandi salah.',
      };
      for (const [lang, message] of Object.entries(expected)) {
        // distinct unknown identifiers: they count toward lockout just like real accounts
        const res = await login(ctx, `nobody_${lang}`, 'x', { acceptLanguage: lang });
        expect(res.body.message, lang).toBe(expected[lang]);
        expect(message).toBe(res.body.message);
      }
      const bad = await http(ctx)
        .post(`${API}/auth/login`)
        .set('Accept-Language', 'pt-TL,pt;q=0.9')
        .send({});
      expect(bad.body.message).toBe('Alguns campos são inválidos.');
      expect(bad.body.details[0].message).toMatch(/obrigatório|inválido/i);
    });

    it('locks the account after repeated failures — even the correct password is refused', async () => {
      const user = await createUser(ctx, ['AUDITOR']);
      for (let i = 0; i < 2; i++)
        expect((await login(ctx, user.username, 'nope-nope-nope')).status).toBe(401);
      const third = await login(ctx, user.username, 'nope-nope-nope');
      expect(third.status).toBe(429);
      expect(third.body).toMatchObject({ code: 'ACCOUNT_LOCKED' });
      expect(third.body.message).toContain('15');

      const correct = await login(ctx, user.username, user.password);
      expect(correct.status).toBe(429);
      expect(correct.body.code).toBe('ACCOUNT_LOCKED');
    });

    it('audits successful and failed sign-ins', async () => {
      const user = await createUser(ctx, ['AUDITOR']);
      await login(ctx, user.username, 'bad-password-123');
      await login(ctx, user.username, user.password);
      const actions = (
        await ctx.prisma.auditLog.findMany({
          where: { OR: [{ actorUserId: user.id }, { actorUsername: user.username }] },
          orderBy: { sequenceNo: 'asc' },
        })
      ).map((a) => a.action);
      expect(actions).toEqual(['AUTH_LOGIN_FAILED', 'AUTH_LOGIN']);
    });
  });

  describe('access token and permissions', () => {
    it('401 without / with a garbage / with a forged token', async () => {
      expect((await http(ctx).get(`${API}/auth/me`)).status).toBe(401);
      expect((await http(ctx).get(`${API}/auth/me`).set(bearer('abc.def.ghi'))).status).toBe(401);
      const user = await createUser(ctx, ['AUDITOR']);
      const token = await accessTokenFor(ctx, user);
      const [h, p, s] = token.split('.');
      const forged = `${h}.${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p!, 'base64url').toString()), sub: '00000000-0000-4000-8000-000000000000' })).toString('base64url')}.${s}`;
      expect((await http(ctx).get(`${API}/auth/me`).set(bearer(forged))).status).toBe(401);
    });

    it('enforces @RequirePermissions per role (403 vs 200)', async () => {
      const hr = await createUser(ctx, ['HR_DATA_ENTRY']);
      const auditor = await createUser(ctx, ['AUDITOR']);
      const verifier = await createUser(ctx, ['SECURITY_VERIFIER']);
      const hrToken = await accessTokenFor(ctx, hr);
      const auditorToken = await accessTokenFor(ctx, auditor);
      const verifierToken = await accessTokenFor(ctx, verifier);

      expect((await http(ctx).get(`${API}/audit`).set(bearer(hrToken))).status).toBe(403);
      expect((await http(ctx).get(`${API}/audit/verify`).set(bearer(hrToken))).status).toBe(403);
      expect((await http(ctx).get(`${API}/license`).set(bearer(verifierToken))).status).toBe(403);
      expect((await http(ctx).get(`${API}/audit`).set(bearer(auditorToken))).status).toBe(200);
      expect((await http(ctx).get(`${API}/audit/verify`).set(bearer(auditorToken))).status).toBe(
        200,
      );
      // auditors are read-only: they may view the licence but not upload one
      expect((await http(ctx).get(`${API}/license`).set(bearer(auditorToken))).status).toBe(200);
      expect(
        (await http(ctx).post(`${API}/license`).set(bearer(auditorToken)).send({})).status,
      ).toBe(403);
      const indonesian = await createUser(ctx, ['HR_DATA_ENTRY'], { language: 'id' });
      const forbidden = await http(ctx)
        .get(`${API}/audit`)
        .set(bearer(await accessTokenFor(ctx, indonesian)));
      expect(forbidden.body).toMatchObject({
        code: 'FORBIDDEN',
        message: 'Anda tidak memiliki izin untuk melakukan tindakan ini.',
      });
    });

    it('a deactivated user loses access immediately, even with a valid token', async () => {
      const user = await createUser(ctx, ['AUDITOR']);
      const token = await accessTokenFor(ctx, user);
      expect((await http(ctx).get(`${API}/auth/me`).set(bearer(token))).status).toBe(200);
      await ctx.prisma.user.update({ where: { id: user.id }, data: { isActive: false } });
      expect((await http(ctx).get(`${API}/auth/me`).set(bearer(token))).status).toBe(401);
    });

    it('permission changes apply to existing tokens on the next request', async () => {
      const user = await createUser(ctx, ['SECURITY_VERIFIER']);
      const token = await accessTokenFor(ctx, user);
      expect((await http(ctx).get(`${API}/audit`).set(bearer(token))).status).toBe(403);
      const auditorRole = await ctx.prisma.role.findUniqueOrThrow({ where: { name: 'AUDITOR' } });
      await ctx.prisma.userRole.create({ data: { userId: user.id, roleId: auditorRole.id } });
      expect((await http(ctx).get(`${API}/audit`).set(bearer(token))).status).toBe(200);
    });

    it('health is public', async () => {
      const res = await http(ctx).get(`${API}/health`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ database: true });
    });
  });

  describe('refresh-token rotation and reuse detection', () => {
    it('rotates on every refresh and issues a working access token', async () => {
      const user = await createUser(ctx, ['AUDITOR']);
      const first = await login(ctx, user.username, user.password);
      const cookie1 = refreshCookie(first)!;

      const refreshed = await http(ctx)
        .post(`${API}/auth/refresh`)
        .set('Cookie', `pass670_rt=${cookie1}`);
      expect(refreshed.status).toBe(200);
      const cookie2 = refreshCookie(refreshed)!;
      expect(cookie2).toBeTruthy();
      expect(cookie2).not.toBe(cookie1);
      expect(
        (await http(ctx).get(`${API}/auth/me`).set(bearer(refreshed.body.accessToken))).status,
      ).toBe(200);

      const sessions = await ctx.prisma.refreshSession.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(sessions).toHaveLength(2);
      expect(sessions[0]!.familyId).toBe(sessions[1]!.familyId);
      expect(sessions[0]!.revokedAt).not.toBeNull();
      expect(sessions[0]!.replacedById).toBe(sessions[1]!.id);
    });

    it('replaying a retired token revokes the whole family (theft response)', async () => {
      const user = await createUser(ctx, ['AUDITOR']);
      const first = await login(ctx, user.username, user.password);
      const cookie1 = refreshCookie(first)!;
      const second = await http(ctx)
        .post(`${API}/auth/refresh`)
        .set('Cookie', `pass670_rt=${cookie1}`);
      const cookie2 = refreshCookie(second)!;

      // age the rotation beyond the benign-race grace window
      await ctx.prisma.refreshSession.updateMany({
        where: { tokenHash: sha256Hex(cookie1) },
        data: { revokedAt: new Date(Date.now() - 60_000) },
      });

      const replay = await http(ctx)
        .post(`${API}/auth/refresh`)
        .set('Cookie', `pass670_rt=${cookie1}`);
      expect(replay.status).toBe(401);
      expect(replay.body.code).toBe('TOKEN_REUSED');

      // the attacker AND the legitimate holder are both cut off
      expect(
        (await http(ctx).post(`${API}/auth/refresh`).set('Cookie', `pass670_rt=${cookie2}`)).status,
      ).toBe(401);
      expect(
        (await http(ctx).get(`${API}/auth/me`).set(bearer(second.body.accessToken))).status,
      ).toBe(401);
    });

    it('a quick double-refresh (two tabs) is rejected but does not log the user out', async () => {
      const user = await createUser(ctx, ['AUDITOR']);
      const first = await login(ctx, user.username, user.password);
      const cookie1 = refreshCookie(first)!;
      const winner = await http(ctx)
        .post(`${API}/auth/refresh`)
        .set('Cookie', `pass670_rt=${cookie1}`);
      const loser = await http(ctx)
        .post(`${API}/auth/refresh`)
        .set('Cookie', `pass670_rt=${cookie1}`);
      expect(winner.status).toBe(200);
      expect(loser.status).toBe(401);
      expect(
        (
          await http(ctx)
            .post(`${API}/auth/refresh`)
            .set('Cookie', `pass670_rt=${refreshCookie(winner)!}`)
        ).status,
      ).toBe(200);
    });

    it('concurrent refreshes with one token produce exactly one new session', async () => {
      const user = await createUser(ctx, ['AUDITOR']);
      const cookie = refreshCookie(await login(ctx, user.username, user.password))!;
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          http(ctx).post(`${API}/auth/refresh`).set('Cookie', `pass670_rt=${cookie}`),
        ),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(await ctx.prisma.refreshSession.count({ where: { userId: user.id } })).toBe(2);
    });

    it('expired and unknown refresh tokens are rejected and the cookie is cleared', async () => {
      const user = await createUser(ctx, ['AUDITOR']);
      const cookie = refreshCookie(await login(ctx, user.username, user.password))!;
      await ctx.prisma.refreshSession.updateMany({
        where: { userId: user.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const expired = await http(ctx)
        .post(`${API}/auth/refresh`)
        .set('Cookie', `pass670_rt=${cookie}`);
      expect(expired.status).toBe(401);
      expect(expired.body.code).toBe('TOKEN_EXPIRED');
      expect((expired.headers['set-cookie'] as unknown as string[])[0]).toMatch(/pass670_rt=;/);
      expect(
        (await http(ctx).post(`${API}/auth/refresh`).set('Cookie', 'pass670_rt=nonsense')).status,
      ).toBe(401);
      expect((await http(ctx).post(`${API}/auth/refresh`)).status).toBe(401);
    });

    it('logout revokes the session (access token dies too) and is idempotent', async () => {
      const user = await createUser(ctx, ['AUDITOR']);
      const res = await login(ctx, user.username, user.password);
      const cookie = refreshCookie(res)!;
      expect((await http(ctx).get(`${API}/auth/me`).set(bearer(res.body.accessToken))).status).toBe(
        200,
      );

      const out = await http(ctx).post(`${API}/auth/logout`).set('Cookie', `pass670_rt=${cookie}`);
      expect(out.status).toBe(204);
      expect((await http(ctx).get(`${API}/auth/me`).set(bearer(res.body.accessToken))).status).toBe(
        401,
      );
      expect(
        (await http(ctx).post(`${API}/auth/refresh`).set('Cookie', `pass670_rt=${cookie}`)).status,
      ).toBe(401);
      expect(
        (await http(ctx).post(`${API}/auth/logout`).set('Cookie', `pass670_rt=${cookie}`)).status,
      ).toBe(204);
      expect((await http(ctx).post(`${API}/auth/logout`)).status).toBe(204);
    });
  });

  describe('forced password change (seeded / reset accounts)', () => {
    it('blocks everything except profile & change-password until the password is changed', async () => {
      const user = await createUser(ctx, ['SUPER_ADMIN'], { mustChangePassword: true });
      const first = await login(ctx, user.username, user.password);
      const token = first.body.accessToken as string;
      expect(first.body.user.mustChangePassword).toBe(true);

      expect((await http(ctx).get(`${API}/auth/me`).set(bearer(token))).status).toBe(200);
      const blocked = await http(ctx).get(`${API}/license`).set(bearer(token));
      expect(blocked.status).toBe(403);
      expect(blocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');

      // second device signed in before the change
      const otherDevice = await login(ctx, user.username, user.password);

      const newPassword = 'An0ther!StrongPass#2';
      const wrongCurrent = await http(ctx)
        .post(`${API}/auth/change-password`)
        .set(bearer(token))
        .send({ currentPassword: 'wrong', newPassword });
      expect(wrongCurrent.status).toBe(401);
      const weak = await http(ctx)
        .post(`${API}/auth/change-password`)
        .set(bearer(token))
        .send({ currentPassword: user.password, newPassword: 'short' });
      expect(weak.status).toBe(400);
      const same = await http(ctx)
        .post(`${API}/auth/change-password`)
        .set(bearer(token))
        .send({ currentPassword: user.password, newPassword: user.password });
      expect(same.status).toBe(400);

      const changed = await http(ctx)
        .post(`${API}/auth/change-password`)
        .set(bearer(token))
        .send({ currentPassword: user.password, newPassword });
      expect(changed.status).toBe(204);

      expect((await http(ctx).get(`${API}/license`).set(bearer(token))).status).toBe(200); // same session keeps working
      expect(
        (await http(ctx).get(`${API}/auth/me`).set(bearer(otherDevice.body.accessToken))).status,
      ).toBe(401); // others signed out
      expect((await login(ctx, user.username, user.password)).status).toBe(401); // old password dead
      expect((await login(ctx, user.username, newPassword)).status).toBe(200);
      expect(
        await ctx.prisma.auditLog.count({
          where: { actorUserId: user.id, action: 'USER_UPDATED' },
        }),
      ).toBeGreaterThanOrEqual(1);
    });
  });

  describe('profile', () => {
    it('lets users persist their language, which then drives API message language', async () => {
      const user = await createUser(ctx, ['AUDITOR']);
      const token = await accessTokenFor(ctx, user);
      const res = await http(ctx)
        .patch(`${API}/auth/profile`)
        .set(bearer(token))
        .send({ language: 'pt' });
      expect(res.status).toBe(200);
      expect(res.body.language).toBe('pt');
      // preference wins over the browser header (see the Tetum user below)
      const hr = await createUser(ctx, ['HR_DATA_ENTRY'], { language: 'tet' });
      const hrToken = await accessTokenFor(ctx, hr);
      const denied = await http(ctx)
        .get(`${API}/audit`)
        .set(bearer(hrToken))
        .set('Accept-Language', 'en');
      expect(denied.body.message).toBe("Ita-boot la iha permisaun atu halo asaun ida-ne'e.");
      expect(
        (await http(ctx).patch(`${API}/auth/profile`).set(bearer(token)).send({ language: 'xx' }))
          .status,
      ).toBe(400);
    });
  });

  describe('two-factor authentication (TOTP)', () => {
    it('setup → enable → login requires a code → replay is rejected → disable needs password + code', async () => {
      const user = await createUser(ctx, ['APPROVER']);
      const token = await accessTokenFor(ctx, user);

      const setup = await http(ctx).post(`${API}/auth/mfa/setup`).set(bearer(token));
      expect(setup.status).toBe(200);
      expect(setup.body.otpauthUri).toMatch(/^otpauth:\/\/totp\/670PASS:/);
      const stored = await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(stored.mfaEnabled).toBe(false);
      expect(stored.mfaSecretEncrypted).toMatch(/^v1\./);
      expect(stored.mfaSecretEncrypted).not.toContain(setup.body.secret); // encrypted at rest

      const totp = new OTPAuth.TOTP({
        secret: OTPAuth.Secret.fromBase32(setup.body.secret),
        digits: 6,
        period: 30,
        algorithm: 'SHA1',
      });
      const at = (steps: number) => totp.generate({ timestamp: Date.now() + steps * 30_000 });

      expect(
        (await http(ctx).post(`${API}/auth/mfa/enable`).set(bearer(token)).send({ code: '000000' }))
          .status,
      ).toBe(401);
      expect(
        (
          await http(ctx)
            .post(`${API}/auth/mfa/enable`)
            .set(bearer(token))
            .send({ code: at(0) })
        ).status,
      ).toBe(204);
      expect((await http(ctx).post(`${API}/auth/mfa/setup`).set(bearer(token))).status).toBe(409);

      const needsCode = await login(ctx, user.username, user.password);
      expect(needsCode.status).toBe(401);
      expect(needsCode.body.code).toBe('MFA_REQUIRED');
      expect(needsCode.headers['set-cookie']).toBeUndefined();

      const ok = await login(ctx, user.username, user.password, { totpCode: at(1) });
      expect(ok.status).toBe(200);
      expect(ok.body.user.mfaEnabled).toBe(true);

      const replay = await login(ctx, user.username, user.password, { totpCode: at(1) });
      expect(replay.status).toBe(401);
      expect(replay.body.code).toBe('MFA_INVALID');

      const wrongPassword = await http(ctx)
        .post(`${API}/auth/mfa/disable`)
        .set(bearer(ok.body.accessToken))
        .send({ password: 'nope', code: at(-1) });
      expect(wrongPassword.status).toBe(401);
      const disabled = await http(ctx)
        .post(`${API}/auth/mfa/disable`)
        .set(bearer(ok.body.accessToken))
        .send({ password: user.password, code: at(-1) });
      expect(disabled.status).toBe(204);
      expect((await login(ctx, user.username, user.password)).status).toBe(200);
      expect(
        await ctx.prisma.auditLog.count({
          where: { actorUserId: user.id, action: 'AUTH_MFA_ENABLED' },
        }),
      ).toBe(1);
    });
  });
});
