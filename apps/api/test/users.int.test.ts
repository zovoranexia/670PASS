import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  API,
  STRONG_PASSWORD,
  accessTokenFor,
  bearer,
  createUser,
  http,
  login,
  randomSuffix,
  seedBase,
} from './helpers/fixtures.js';
import { HAS_DB, createTestApp, type TestContext } from './helpers/test-app.js';

describe.skipIf(!HAS_DB)('users and roles administration', () => {
  let ctx: TestContext;
  let admin: Awaited<ReturnType<typeof createUser>>;
  let adminToken: string;
  const roleId = async (name: string) =>
    (await ctx.prisma.role.findUniqueOrThrow({ where: { name } })).id;

  beforeAll(async () => {
    ctx = await createTestApp();
    await seedBase(ctx);
    admin = await createUser(ctx, ['SUPER_ADMIN']);
    adminToken = await accessTokenFor(ctx, admin);
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const req = (
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    token = adminToken,
    body?: object,
  ) => {
    const r = http(ctx)[method](`${API}${path}`).set(bearer(token));
    return body ? r.send(body) : r;
  };
  let n = 0;
  const newUser = (over: object = {}) => ({
    username: `staff_${randomSuffix()}_${++n}`,
    email: `staff${n}_${randomSuffix()}@example.org`,
    fullName: 'New Staff Member',
    roleIds: [] as string[],
    ...over,
  });

  describe('users', () => {
    it('is readable by auditors, manageable only by user managers', async () => {
      const auditor = await createUser(ctx, ['AUDITOR']);
      const hr = await createUser(ctx, ['HR_DATA_ENTRY']);
      expect((await req('get', '/users', await accessTokenFor(ctx, auditor))).status).toBe(200);
      expect((await req('get', '/users', await accessTokenFor(ctx, hr))).status).toBe(403);
      const body = newUser({ roleIds: [await roleId('AUDITOR')] });
      expect((await req('post', '/users', await accessTokenFor(ctx, auditor), body)).status).toBe(
        403,
      );
    });

    it('creates a user with a generated temporary password that must be changed at first sign-in', async () => {
      const res = await req(
        'post',
        '/users',
        adminToken,
        newUser({ roleIds: [await roleId('APPROVER')], language: 'pt' }),
      );
      expect(res.status).toBe(201);
      expect(res.body.user).toMatchObject({
        language: 'pt',
        isActive: true,
        mustChangePassword: true,
        mfaEnabled: false,
        roles: [{ name: 'APPROVER' }],
      });
      expect(res.body.temporaryPassword).toMatch(/^[\x21-\x7e]{20}$/);
      expect(JSON.stringify(res.body.user)).not.toMatch(/passwordHash|temporaryPassword/);

      const signIn = await login(ctx, res.body.user.username, res.body.temporaryPassword);
      expect(signIn.status).toBe(200);
      expect(signIn.body.user.mustChangePassword).toBe(true);
      expect((await req('get', '/license', signIn.body.accessToken)).body.code).toBe(
        'PASSWORD_CHANGE_REQUIRED',
      );
      const row = await ctx.prisma.user.findUniqueOrThrow({ where: { id: res.body.user.id } });
      expect(row.passwordHash.startsWith('$argon2id$')).toBe(true);
      expect(
        JSON.stringify(
          await ctx.prisma.auditLog.findMany({ where: { entityId: row.id } }),
          (_k, v) => (typeof v === 'bigint' ? v.toString() : v),
        ),
      ).not.toContain(res.body.temporaryPassword);
    });

    it('accepts an explicit password (policy enforced, never echoed) and validates input', async () => {
      const ok = await req(
        'post',
        '/users',
        adminToken,
        newUser({ password: STRONG_PASSWORD, roleIds: [await roleId('AUDITOR')] }),
      );
      expect(ok.status).toBe(201);
      expect(ok.body.temporaryPassword).toBeUndefined();
      expect((await login(ctx, ok.body.user.username, STRONG_PASSWORD)).status).toBe(200);

      const roleIds = [await roleId('AUDITOR')];
      expect(
        (await req('post', '/users', adminToken, newUser({ password: 'weak', roleIds }))).status,
      ).toBe(400);
      expect((await req('post', '/users', adminToken, newUser({ roleIds: [] }))).status).toBe(400);
      expect(
        (await req('post', '/users', adminToken, newUser({ email: 'nope', roleIds }))).status,
      ).toBe(400);
      expect(
        (await req('post', '/users', adminToken, newUser({ username: 'a b', roleIds }))).status,
      ).toBe(400);
      expect(
        (
          await req(
            'post',
            '/users',
            adminToken,
            newUser({ roleIds: ['3f2b8c1e-5a47-4d9b-8e21-0c6f7a9d1b34'] }),
          )
        ).body.code,
      ).toBe('ROLE_NOT_FOUND');
    });

    it('rejects duplicate usernames and e-mail addresses (case-insensitively for e-mail storage)', async () => {
      const roleIds = [await roleId('AUDITOR')];
      const first = (await req('post', '/users', adminToken, newUser({ roleIds }))).body.user;
      const dupName = await req(
        'post',
        '/users',
        adminToken,
        newUser({ username: first.username, roleIds }),
      );
      expect(dupName.status).toBe(409);
      expect(dupName.body.code).toBe('DUPLICATE_USERNAME');
      const dupMail = await req(
        'post',
        '/users',
        adminToken,
        newUser({ email: first.email.toUpperCase(), roleIds }),
      );
      expect(dupMail.status).toBe(409);
      expect(dupMail.body.code).toBe('DUPLICATE_EMAIL');
    });

    it('lists with search, role and status filters and pagination', async () => {
      const marker = `zzfind${randomSuffix()}`;
      const roleIds = [await roleId('PRINT_OPERATOR')];
      for (let i = 0; i < 3; i++)
        await req('post', '/users', adminToken, newUser({ fullName: `${marker} ${i}`, roleIds }));
      const page = await req('get', `/users?search=${marker}&pageSize=2&sortDir=asc`);
      expect(page.body).toMatchObject({ total: 3, pageSize: 2 });
      expect(page.body.items).toHaveLength(2);
      const byRole = await req('get', `/users?roleId=${roleIds[0]}&search=${marker}`);
      expect(byRole.body.total).toBe(3);
      expect((await req('get', `/users?active=false&search=${marker}`)).body.total).toBe(0);
    });

    it('PATCH changes only what was sent (language is not reset), audited with before/after', async () => {
      const created = (
        await req(
          'post',
          '/users',
          adminToken,
          newUser({ language: 'tet', roleIds: [await roleId('AUDITOR')] }),
        )
      ).body.user;
      const res = await req('patch', `/users/${created.id}`, adminToken, {
        fullName: 'Renamed Person',
      });
      expect(res.body).toMatchObject({
        fullName: 'Renamed Person',
        language: 'tet',
        isActive: true,
      });
      expect(res.body.roles.map((r: { name: string }) => r.name)).toEqual(['AUDITOR']);
      const audit = await ctx.prisma.auditLog.findFirstOrThrow({
        where: { entityId: created.id, action: 'USER_UPDATED' },
        orderBy: { sequenceNo: 'desc' },
      });
      expect(audit.beforeJson).toMatchObject({ fullName: 'New Staff Member', language: 'tet' });
      expect(
        (await req('patch', `/users/${created.id}`, adminToken, { email: 'not-an-email' })).status,
      ).toBe(400);
      expect(
        (
          await req('patch', `/users/3f2b8c1e-5a47-4d9b-8e21-0c6f7a9d1b34`, adminToken, {
            fullName: 'x',
          })
        ).status,
      ).toBe(404);
    });

    it('a role change or deactivation signs the user out immediately', async () => {
      const victim = await createUser(ctx, ['AUDITOR']);
      const token = await accessTokenFor(ctx, victim);
      expect((await req('get', '/audit', token)).status).toBe(200);
      const changed = await req('patch', `/users/${victim.id}`, adminToken, {
        roleIds: [await roleId('SECURITY_VERIFIER')],
      });
      expect(changed.status).toBe(200);
      expect((await req('get', '/audit', token)).status).toBe(401); // session revoked, must sign in again
      const fresh = await accessTokenFor(ctx, victim);
      expect((await req('get', '/audit', fresh)).status).toBe(403); // and now has the new permissions

      await req('patch', `/users/${victim.id}`, adminToken, { isActive: false });
      expect((await login(ctx, victim.username, victim.password)).status).toBe(401);
      await req('patch', `/users/${victim.id}`, adminToken, { isActive: true });
      expect((await login(ctx, victim.username, victim.password)).status).toBe(200);
    });

    it('never lets the account that is signed in deactivate itself', async () => {
      const res = await req('patch', `/users/${admin.id}`, adminToken, { isActive: false });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('CANNOT_DEACTIVATE_SELF');
    });

    it('always keeps one active Super Administrator (deactivation and demotion are both refused for the last one)', async () => {
      const solo = await createTestApp();
      try {
        await seedBase(solo);
        await solo.prisma.user.updateMany({ data: { isActive: false } }); // retire the seeded admin
        const sole = await createUser(solo, ['SUPER_ADMIN']);
        const soleToken = await accessTokenFor(solo, sole);
        const call = (method: 'post' | 'patch', path: string, token: string, body: object) =>
          http(solo)[method](`${API}${path}`).set(bearer(token)).send(body);
        const rid = async (name: string) =>
          (await solo.prisma.role.findUniqueOrThrow({ where: { name } })).id;

        // a delegated manager (so the "self" rule does not apply) who may manage users
        const delegateRole = (
          await call('post', '/roles', soleToken, {
            name: 'DELEGATE',
            displayName: 'Delegate',
            permissions: ['user:read', 'user:manage', 'person:read'],
          })
        ).body;
        const withinRole = (
          await call('post', '/roles', soleToken, {
            name: 'WITHIN',
            displayName: 'Within',
            permissions: ['person:read'],
          })
        ).body;
        const manager = await createUser(solo, ['SUPER_ADMIN']);
        await solo.prisma.userRole.deleteMany({ where: { userId: manager.id } });
        await solo.prisma.userRole.create({
          data: { userId: manager.id, roleId: delegateRole.id },
        });
        const managerToken = await accessTokenFor(solo, manager);

        const deactivate = await call('patch', `/users/${sole.id}`, managerToken, {
          isActive: false,
        });
        expect(deactivate.status).toBe(409);
        expect(deactivate.body.code).toBe('LAST_SUPER_ADMIN');
        const demote = await call('patch', `/users/${sole.id}`, managerToken, {
          roleIds: [withinRole.id],
        });
        expect(demote.status).toBe(409);
        expect(demote.body.code).toBe('LAST_SUPER_ADMIN');
        expect(
          (await solo.prisma.user.findUniqueOrThrow({ where: { id: sole.id } })).isActive,
        ).toBe(true);

        // once a second Super Administrator exists, the first can be retired
        await call('post', '/users', soleToken, {
          username: `second_${randomSuffix()}`,
          email: `s_${randomSuffix()}@t.local`,
          fullName: 'Second',
          roleIds: [await rid('SUPER_ADMIN')],
        });
        expect(
          (await call('patch', `/users/${sole.id}`, managerToken, { isActive: false })).status,
        ).toBe(200);
      } finally {
        await solo.close();
      }
    });
  });

  describe('credential recovery', () => {
    it('resets a password: temporary password once, old one dead, sessions revoked, change forced', async () => {
      const user = await createUser(ctx, ['HR_DATA_ENTRY']);
      const token = await accessTokenFor(ctx, user);
      const res = await req('post', `/users/${user.id}/reset-password`);
      expect(res.status).toBe(200);
      expect(res.body.temporaryPassword).toMatch(/^[\x21-\x7e]{20}$/);
      expect((await req('get', '/auth/me', token)).status).toBe(401);
      expect((await login(ctx, user.username, user.password)).status).toBe(401);
      const again = await login(ctx, user.username, res.body.temporaryPassword);
      expect(again.status).toBe(200);
      expect(again.body.user.mustChangePassword).toBe(true);
      expect(
        (
          await req(
            'post',
            `/users/${user.id}/reset-password`,
            await accessTokenFor(ctx, await createUser(ctx, ['AUDITOR'])),
          )
        ).status,
      ).toBe(403);
    });

    it('clears a lost authenticator and unlocks a brute-force lock', async () => {
      const user = await createUser(ctx, ['APPROVER']);
      await ctx.prisma.user.update({
        where: { id: user.id },
        data: { mfaEnabled: true, mfaSecretEncrypted: 'v1.a.b.c' },
      });
      expect((await req('post', `/users/${user.id}/reset-mfa`)).status).toBe(204);
      expect(
        (await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } })).mfaSecretEncrypted,
      ).toBeNull();
      expect((await login(ctx, user.username, user.password)).status).toBe(200);

      for (let i = 0; i < 3; i++) await login(ctx, user.username, 'wrong-password-123');
      expect((await login(ctx, user.username, user.password)).status).toBe(429);
      expect((await req('post', `/users/${user.id}/unlock`)).status).toBe(204);
      expect((await login(ctx, user.username, user.password)).status).toBe(200);
    });
  });

  describe('roles', () => {
    it('lists the six built-in roles with their permissions and user counts, plus the catalogue', async () => {
      const roles = (await req('get', '/roles')).body as Array<{
        name: string;
        isSystem: boolean;
        permissions: string[];
        userCount: number;
      }>;
      expect(
        roles
          .filter((r) => r.isSystem)
          .map((r) => r.name)
          .sort(),
      ).toEqual([
        'APPROVER',
        'AUDITOR',
        'HR_DATA_ENTRY',
        'PRINT_OPERATOR',
        'SECURITY_VERIFIER',
        'SUPER_ADMIN',
      ]);
      expect(roles.find((r) => r.name === 'SECURITY_VERIFIER')).toMatchObject({
        permissions: ['verify:scan'],
      });
      expect(roles.find((r) => r.name === 'SUPER_ADMIN')!.userCount).toBeGreaterThan(0);
      const catalogue = (await req('get', '/roles/permissions')).body;
      expect(catalogue.permissions).toContain('card:approve');
      expect(catalogue.groups.card).toContain('card:approve');
      expect(
        (
          await req(
            'get',
            '/roles',
            await accessTokenFor(ctx, await createUser(ctx, ['HR_DATA_ENTRY'])),
          )
        ).status,
      ).toBe(403);
    });

    it('creates, edits and deletes a custom role; changes apply to signed-in users on their next request', async () => {
      const created = await req('post', '/roles', adminToken, {
        name: 'kiosk_clerk',
        displayName: 'Kiosk clerk',
        permissions: ['person:read', 'dashboard:read', 'person:read'],
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({
        name: 'KIOSK_CLERK',
        isSystem: false,
        userCount: 0,
        permissions: ['dashboard:read', 'person:read'],
      });
      expect(
        (
          await req('post', '/roles', adminToken, {
            name: 'KIOSK_CLERK',
            displayName: 'Dup',
            permissions: ['person:read'],
          })
        ).body.code,
      ).toBe('ROLE_NAME_TAKEN');
      expect(
        (
          await req('post', '/roles', adminToken, {
            name: 'x',
            displayName: 'Bad',
            permissions: ['person:read'],
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await req('post', '/roles', adminToken, {
            name: 'BAD_PERMS',
            displayName: 'Bad',
            permissions: ['root:everything'],
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await req('post', '/roles', adminToken, {
            name: 'NO_PERMS',
            displayName: 'Bad',
            permissions: [],
          })
        ).status,
      ).toBe(400);

      const member = (
        await req(
          'post',
          '/users',
          adminToken,
          newUser({ password: STRONG_PASSWORD, roleIds: [created.body.id] }),
        )
      ).body.user;
      await ctx.prisma.user.update({
        where: { id: member.id },
        data: { mustChangePassword: false },
      }); // (first sign-in change already done)
      const token = (await login(ctx, member.username, STRONG_PASSWORD)).body.accessToken as string;
      expect((await req('get', '/persons', token)).status).toBe(200);
      expect((await req('get', '/consumables', token)).status).toBe(403);

      const updated = await req('patch', `/roles/${created.body.id}`, adminToken, {
        permissions: ['person:read', 'consumable:read'],
        displayName: 'Kiosk clerk (stock)',
      });
      expect(updated.body).toMatchObject({
        displayName: 'Kiosk clerk (stock)',
        permissions: ['consumable:read', 'person:read'],
        userCount: 1,
      });
      expect((await req('get', '/consumables', token)).status).toBe(200); // same token, new permission
      expect((await req('get', '/dashboard/summary', token)).status).toBe(403); // dropped permission

      expect((await req('delete', `/roles/${created.body.id}`)).status).toBe(409); // still assigned
      await req('patch', `/users/${member.id}`, adminToken, { roleIds: [await roleId('AUDITOR')] });
      expect((await req('delete', `/roles/${created.body.id}`)).status).toBe(204);
      expect(
        await ctx.prisma.auditLog.count({
          where: { action: 'ROLE_UPDATED', entityId: created.body.id },
        }),
      ).toBe(3);
    });

    it('built-in roles cannot be modified or deleted', async () => {
      const approver = await roleId('APPROVER');
      const patch = await req('patch', `/roles/${approver}`, adminToken, {
        permissions: ['card:approve', 'user:manage'],
      });
      expect(patch.status).toBe(409);
      expect(patch.body.code).toBe('ROLE_SYSTEM_IMMUTABLE');
      expect((await req('delete', `/roles/${approver}`)).body.code).toBe('ROLE_SYSTEM_IMMUTABLE');
      expect(
        (
          await req('patch', `/roles/3f2b8c1e-5a47-4d9b-8e21-0c6f7a9d1b34`, adminToken, {
            displayName: 'x',
          })
        ).status,
      ).toBe(404);
    });

    it('prevents privilege escalation through roles and user assignment', async () => {
      // A delegated administrator who may manage users and roles, but holds only a few permissions.
      const delegate = (
        await req('post', '/roles', adminToken, {
          name: 'DELEGATE',
          displayName: 'Delegate',
          permissions: ['user:read', 'user:manage', 'role:read', 'role:manage', 'person:read'],
        })
      ).body;
      const person = (
        await req(
          'post',
          '/users',
          adminToken,
          newUser({ password: STRONG_PASSWORD, roleIds: [delegate.id] }),
        )
      ).body.user;
      await ctx.prisma.user.update({
        where: { id: person.id },
        data: { mustChangePassword: false },
      });
      const dToken = (await login(ctx, person.username, STRONG_PASSWORD)).body
        .accessToken as string;

      // cannot craft a role containing permissions it does not hold…
      const grab = await req('post', '/roles', dToken, {
        name: 'GRAB',
        displayName: 'Grab',
        permissions: ['person:read', 'card:approve'],
      });
      expect(grab.status).toBe(403);
      expect(grab.body.code).toBe('ROLE_ESCALATION');
      // …but can create a role within its own permissions
      const within = await req('post', '/roles', dToken, {
        name: 'WITHIN',
        displayName: 'Within',
        permissions: ['person:read'],
      });
      expect(within.status).toBe(201);
      expect(
        (
          await req('patch', `/roles/${within.body.id}`, dToken, {
            permissions: ['person:read', 'audit:read'],
          })
        ).body.code,
      ).toBe('ROLE_ESCALATION');

      // cannot assign roles that carry permissions it lacks (SUPER_ADMIN, APPROVER…)
      const target = await createUser(ctx, ['AUDITOR']);
      for (const name of ['SUPER_ADMIN', 'APPROVER', 'HR_DATA_ENTRY']) {
        const res = await req('patch', `/users/${target.id}`, dToken, {
          roleIds: [await roleId(name)],
        });
        expect(res.status, name).toBe(403);
        expect(res.body.code).toBe('ROLE_ESCALATION');
      }
      expect(
        (await req('post', '/users', dToken, newUser({ roleIds: [await roleId('SUPER_ADMIN')] })))
          .status,
      ).toBe(403);
      expect(
        (await req('patch', `/users/${target.id}`, dToken, { roleIds: [within.body.id] })).status,
      ).toBe(200);
    });
  });
});
