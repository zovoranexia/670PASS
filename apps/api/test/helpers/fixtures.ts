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

// ───────────────────────── Phase 3 fixtures ─────────────────────────

import sharp from 'sharp';
import type { PersonCategory } from '@670pass/shared';

export const randomSuffix = () => randomBytes(4).toString('hex');

export async function makeDepartment(ctx: TestContext, name = `Dept ${randomSuffix()}`) {
  return ctx.prisma.department.create({ data: { code: `D${randomSuffix().toUpperCase()}`, name } });
}

export async function makePerson(
  ctx: TestContext,
  departmentId: string,
  overrides: Partial<{
    category: PersonCategory;
    fullName: string;
    status: 'ACTIVE' | 'SUSPENDED';
    employeeOrMemberNo: string;
  }> = {},
) {
  return ctx.prisma.person.create({
    data: {
      employeeOrMemberNo: overrides.employeeOrMemberNo ?? `E-${randomSuffix()}`,
      fullName: overrides.fullName ?? `Person ${randomSuffix()}`,
      departmentId,
      category: overrides.category ?? 'PERMANENT_STAFF',
      status: overrides.status ?? 'ACTIVE',
    },
  });
}

/** A real, decodable portrait: noisy gradient so JPEG compression has something to chew on. */
export function portraitJpeg(width = 600, height = 800): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 7 + (i >> 9)) & 0xff;
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 80 })
    .toBuffer();
}

/** Transparent PNG with a black stroke — what the signature pad exports. */
export function signaturePng(): Promise<Buffer> {
  return sharp({
    create: { width: 400, height: 150, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([
      {
        input: {
          create: {
            width: 220,
            height: 6,
            channels: 4,
            background: { r: 0, g: 0, b: 0, alpha: 1 },
          },
        },
        left: 60,
        top: 70,
      },
    ])
    .png()
    .toBuffer();
}

export function blankTransparentPng(): Promise<Buffer> {
  return sharp({
    create: { width: 200, height: 80, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .png()
    .toBuffer();
}
