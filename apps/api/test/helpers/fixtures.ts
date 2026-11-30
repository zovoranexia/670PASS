import { randomBytes } from 'node:crypto';
import type { SystemRole } from '@670pass/shared';
import request from 'supertest';
import { PasswordService } from '../../src/auth/password.service.js';
import { runSeed } from '../../src/seed/seed.js';
import type { TestContext } from './test-app.js';

export const API = '/api/v1';
export const STRONG_PASSWORD = 'Str0ng!Passw0rd#1';

const unique = () => randomBytes(4).toString('hex');

/** Idempotent: roles, permissions, settings, templates, signing key, consumables (+ a seeded admin). */
export function seedBase(ctx: TestContext) {
  return runSeed(ctx.prisma, { masterKey: ctx.config.masterKey, adminPassword: STRONG_PASSWORD });
}

export interface TestUser {
  id: string;
  username: string;
  email: string;
  password: string;
}

export async function createUser(
  ctx: TestContext,
  roles: SystemRole[],
  options: {
    password?: string;
    mustChangePassword?: boolean;
    language?: 'en' | 'tet' | 'pt' | 'id';
    isActive?: boolean;
  } = {},
): Promise<TestUser> {
  const password = options.password ?? STRONG_PASSWORD;
  const suffix = unique();
  const username = `${roles[0]?.toLowerCase() ?? 'user'}_${suffix}`;
  const roleRows = await ctx.prisma.role.findMany({ where: { name: { in: roles } } });
  const user = await ctx.prisma.user.create({
    data: {
      username,
      email: `${username}@test.local`,
      fullName: `Test ${username}`,
      passwordHash: await ctx.app.get(PasswordService).hash(password),
      mustChangePassword: options.mustChangePassword ?? false,
      language: options.language ?? 'en',
      isActive: options.isActive ?? true,
      roles: { create: roleRows.map((r) => ({ roleId: r.id })) },
    },
  });
  return { id: user.id, username, email: user.email, password };
}

export function http(ctx: TestContext) {
  return request(ctx.app.getHttpServer());
}

export async function login(
  ctx: TestContext,
  username: string,
  password: string,
  extra: { totpCode?: string; acceptLanguage?: string; ip?: string } = {},
): Promise<request.Response> {
  const req = http(ctx)
    .post(`${API}/auth/login`)
    .send({ username, password, totpCode: extra.totpCode });
  if (extra.acceptLanguage) req.set('Accept-Language', extra.acceptLanguage);
  if (extra.ip) req.set('X-Forwarded-For', extra.ip);
  return req;
}

export function refreshCookie(res: { headers: Record<string, unknown> }): string | null {
  const cookies = (res.headers['set-cookie'] as string[] | undefined) ?? [];
  const cookie = cookies.find((c) => c.startsWith('pass670_rt='));
  return cookie ? cookie.split(';')[0]!.slice('pass670_rt='.length) : null;
}

/** Signs in and returns a ready-to-use bearer token. */
export async function accessTokenFor(ctx: TestContext, user: TestUser): Promise<string> {
  const res = await login(ctx, user.username, user.password);
  if (res.status !== 200)
    throw new Error(`login failed for ${user.username}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.accessToken as string;
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
