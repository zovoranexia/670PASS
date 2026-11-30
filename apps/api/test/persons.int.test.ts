import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LicenseService } from '../src/licensing/license.service.js';
import { OBJECT_STORE } from '../src/storage/storage.service.js';
import type { MemoryObjectStore } from '../src/storage/object-store.js';
import {
  API,
  accessTokenFor,
  bearer,
  blankTransparentPng,
  createUser,
  http,
  makeDepartment,
  portraitJpeg,
  signaturePng,
} from './helpers/fixtures.js';
import { HAS_DB, createTestApp, type TestContext } from './helpers/test-app.js';
import { cardAt, createWorld, type World } from './helpers/world.js';

describe.skipIf(!HAS_DB)('persons: CRUD, sensitive data, media, licence', () => {
  let ctx: TestContext;
  let w: World;
  let n = 0;
  const body = (over: object = {}) => ({
    employeeOrMemberNo: `P-${Date.now()}-${++n}`,
    fullName: `  Maria da Silva ${n} `,
    departmentId: w.departmentId,
    category: 'PERMANENT_STAFF',
    ...over,
  });
  const create = (data: object, token = w.tokens.hr) =>
    http(ctx).post(`${API}/persons`).set(bearer(token)).send(data);

  beforeAll(async () => {
    ctx = await createTestApp({ UNLICENSED_PROFILE_CAP: '1000' });
    w = await createWorld(ctx);
  });
  afterAll(async () => {
    await ctx?.close();
  });

  it('creates a profile (trimmed), audited, and returns the department', async () => {
    const res = await create(
      body({
        email: 'maria@example.org',
        phone: '+67077000000',
        bloodType: 'O+',
        joinDate: '2026-01-15',
      }),
    );
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      fullName: expect.stringMatching(/^Maria da Silva \d+$/),
      status: 'ACTIVE',
      syncSource: 'MANUAL',
      bloodType: 'O+',
      joinDate: '2026-01-15',
    });
    expect(res.body.department).toMatchObject({ id: w.departmentId, name: 'Finance' });
    expect(res.body).not.toHaveProperty('nationalIdNoEncrypted');
    const audit = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { action: 'PERSON_CREATED', entityId: res.body.id },
    });
    expect(audit.actorUserId).toBe(w.users.hr.id);
  });

  it('validates input with localised field errors', async () => {
    const ptHr = await createUser(ctx, ['HR_DATA_ENTRY'], { language: 'pt' }); // stored preference wins over headers
    const res = await http(ctx)
      .post(`${API}/persons`)
      .set(bearer(await accessTokenFor(ctx, ptHr)))
      .send(
        body({
          email: 'not-an-email',
          phone: 'abc',
          employeeOrMemberNo: 'bad number!',
          joinDate: '2026-05-01',
          contractEndDate: '2026-01-01',
        }),
      );
    expect(res.status).toBe(400);
    const paths = res.body.details.map((d: { path: string }) => d.path).sort();
    expect(paths).toEqual(['contractEndDate', 'email', 'employeeOrMemberNo', 'phone']);
    expect(JSON.stringify(res.body.details)).toContain(
      'Introduza um endereço de correio eletrónico válido.',
    );
  });

  it('rejects an unknown department and duplicate numbers / national IDs', async () => {
    expect(
      (await create(body({ departmentId: '3f2b8c1e-5a47-4d9b-8e21-0c6f7a9d1b34' }))).status,
    ).toBe(422);
    const first = await create(body({ nationalIdNo: '1234567890' }));
    const dupNo = await create(body({ employeeOrMemberNo: first.body.employeeOrMemberNo }));
    expect(dupNo.status).toBe(409);
    expect(dupNo.body.code).toBe('DUPLICATE_EMPLOYEE_NO');
    const dupId = await create(body({ nationalIdNo: ' 1234567890 ' }));
    expect(dupId.status).toBe(409);
    expect(dupId.body.code).toBe('DUPLICATE_NATIONAL_ID');
  });

  it('encrypts the national ID at rest and reveals it only to holders of person:read_sensitive', async () => {
    const created = await create(body({ nationalIdNo: 'TL-998877' }));
    const row = await ctx.prisma.person.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(row.nationalIdNoEncrypted).toMatch(/^v1\./);
    expect(row.nationalIdNoEncrypted).not.toContain('998877');
    expect(row.nationalIdNoHash).toMatch(/^[0-9a-f]{64}$/);

    const hr = await http(ctx).get(`${API}/persons/${created.body.id}`).set(bearer(w.tokens.hr));
    expect(hr.body.nationalIdNo).toBe('TL-998877');
    for (const role of ['approver', 'operator', 'auditor'] as const) {
      const res = await http(ctx)
        .get(`${API}/persons/${created.body.id}`)
        .set(bearer(w.tokens[role]));
      expect(res.status).toBe(200);
      expect(res.body.hasNationalId).toBe(true);
      expect(res.body).not.toHaveProperty('nationalIdNo');
    }
    const list = await http(ctx)
      .get(`${API}/persons?search=${created.body.employeeOrMemberNo}`)
      .set(bearer(w.tokens.hr));
    expect(JSON.stringify(list.body)).not.toContain('998877'); // never in lists, even for HR
    const audits = JSON.stringify(
      await ctx.prisma.auditLog.findMany({ where: { entityId: created.body.id } }),
      (_k: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v),
    );
    expect(audits).not.toContain('998877');
  });

  it('updates with PATCH semantics: omitted fields are untouched, null clears', async () => {
    const created = await create(
      body({ titleOrRank: 'Officer', email: 'a@b.org', nationalIdNo: '555' }),
    );
    const res = await http(ctx)
      .patch(`${API}/persons/${created.body.id}`)
      .set(bearer(w.tokens.hr))
      .send({ fullName: 'Renamed Person' });
    expect(res.body).toMatchObject({
      fullName: 'Renamed Person',
      titleOrRank: 'Officer',
      email: 'a@b.org',
      hasNationalId: true,
    });
    const cleared = await http(ctx)
      .patch(`${API}/persons/${created.body.id}`)
      .set(bearer(w.tokens.hr))
      .send({ titleOrRank: null, nationalIdNo: null });
    expect(cleared.body).toMatchObject({ titleOrRank: null, hasNationalId: false });
    expect(
      (await ctx.prisma.person.findUniqueOrThrow({ where: { id: created.body.id } }))
        .nationalIdNoHash,
    ).toBeNull();
    const audit = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { action: 'PERSON_UPDATED', entityId: created.body.id },
      orderBy: { sequenceNo: 'desc' },
    });
    expect(audit.beforeJson).toMatchObject({ titleOrRank: 'Officer' });
  });

  it('lists with search, filters, sorting and pagination', async () => {
    const dept = await makeDepartment(ctx, 'Logistics');
    for (const name of ['Zed Logistic', 'Amy Logistic', 'Bob Logistic'])
      await create(body({ fullName: name, departmentId: dept.id, category: 'MEMBER' }));
    const page = await http(ctx)
      .get(`${API}/persons?departmentId=${dept.id}&sortBy=fullName&sortDir=asc&pageSize=2`)
      .set(bearer(w.tokens.auditor));
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ total: 3, page: 1, pageSize: 2 });
    expect(page.body.items.map((p: { fullName: string }) => p.fullName)).toEqual([
      'Amy Logistic',
      'Bob Logistic',
    ]);
    const filtered = await http(ctx)
      .get(`${API}/persons?category=MEMBER&search=zed&departmentId=${dept.id}`)
      .set(bearer(w.tokens.hr));
    expect(filtered.body.items).toHaveLength(1);
    expect(
      (await http(ctx).get(`${API}/persons?sortBy=passwordHash`).set(bearer(w.tokens.hr))).status,
    ).toBe(200); // unknown sort column is ignored, not injected
  });

  it('shows the active card summary on the profile', async () => {
    const card = await cardAt(w, 'ISSUED');
    const res = await http(ctx).get(`${API}/persons/${card.personId}`).set(bearer(w.tokens.hr));
    expect(res.body.activeCard).toMatchObject({
      id: card.cardId,
      cardSerialNo: card.serial,
      status: 'ISSUED',
    });
  });

  it('enforces permissions per role', async () => {
    expect((await create(body(), w.tokens.approver)).status).toBe(403);
    expect((await create(body(), w.tokens.operator)).status).toBe(403);
    expect((await create(body(), w.tokens.auditor)).status).toBe(403);
    expect(
      (
        await http(ctx)
          .patch(`${API}/persons/${(await create(body())).body.id}`)
          .set(bearer(w.tokens.operator))
          .send({ fullName: 'x' })
      ).status,
    ).toBe(403);
  });

  describe('delete', () => {
    it('removes a profile that never had a card (and its media), refuses one that did', async () => {
      const lone = await create(body());
      await http(ctx)
        .put(`${API}/persons/${lone.body.id}/photo`)
        .set(bearer(w.tokens.hr))
        .attach('file', await portraitJpeg(), 'p.jpg');
      const store = ctx.app.get<MemoryObjectStore>(OBJECT_STORE);
      expect([...store.objects.keys()].some((k) => k.startsWith(`persons/${lone.body.id}/`))).toBe(
        true,
      );
      expect(
        (await http(ctx).delete(`${API}/persons/${lone.body.id}`).set(bearer(w.tokens.hr))).status,
      ).toBe(403); // hr has no person:delete
      expect(
        (await http(ctx).delete(`${API}/persons/${lone.body.id}`).set(bearer(w.tokens.admin)))
          .status,
      ).toBe(204);
      expect([...store.objects.keys()].some((k) => k.startsWith(`persons/${lone.body.id}/`))).toBe(
        false,
      );
      expect(
        (await http(ctx).get(`${API}/persons/${lone.body.id}`).set(bearer(w.tokens.hr))).status,
      ).toBe(404);

      const card = await cardAt(w, 'DRAFT');
      const res = await http(ctx)
        .delete(`${API}/persons/${card.personId}`)
        .set(bearer(w.tokens.admin));
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('PERSON_HAS_CARDS');
    });
  });

  describe('photo and signature', () => {
    it('stores a normalised, encrypted 3:4 portrait and serves it back uncached', async () => {
      const person = await create(body());
      const up = await http(ctx)
        .put(`${API}/persons/${person.body.id}/photo`)
        .set(bearer(w.tokens.hr))
        .attach('file', await portraitJpeg(1200, 900), {
          filename: 'wide.jpg',
          contentType: 'image/jpeg',
        });
      expect(up.status).toBe(204);

      const full = await http(ctx)
        .get(`${API}/persons/${person.body.id}/photo`)
        .set(bearer(w.tokens.approver))
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      expect(full.status).toBe(200);
      expect(full.headers['cache-control']).toBe('private, no-store');
      expect(full.headers['x-content-type-options']).toBe('nosniff');
      expect(await sharp(full.body).metadata()).toMatchObject({
        format: 'jpeg',
        width: 900,
        height: 1200,
      });
      const thumb = await http(ctx)
        .get(`${API}/persons/${person.body.id}/photo?size=thumb`)
        .set(bearer(w.tokens.approver))
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      expect(await sharp(thumb.body).metadata()).toMatchObject({ width: 150, height: 200 });

      const store = ctx.app.get<MemoryObjectStore>(OBJECT_STORE);
      const blob = store.objects.get(`persons/${person.body.id}/photo.jpg`)!;
      expect(blob.subarray(0, 5).toString()).toBe('670E1'); // ciphertext only
      expect(
        (await http(ctx).get(`${API}/persons/${person.body.id}`).set(bearer(w.tokens.hr))).body
          .hasPhoto,
      ).toBe(true);
      expect(
        await ctx.prisma.auditLog.count({
          where: { action: 'PERSON_MEDIA_UPDATED', entityId: person.body.id },
        }),
      ).toBe(1);
    });

    it('rejects non-images, executables disguised as JPEG, missing files and tiny photos', async () => {
      const person = await create(body());
      const put = (buf: Buffer | null, field = 'file') => {
        const r = http(ctx).put(`${API}/persons/${person.body.id}/photo`).set(bearer(w.tokens.hr));
        return buf ? r.attach(field, buf, { filename: 'x.jpg', contentType: 'image/jpeg' }) : r;
      };
      expect((await put(Buffer.from('MZ\u0090\u0000 not a jpeg'))).body.code).toBe('IMAGE_INVALID');
      expect((await put(Buffer.from('<svg onload=alert(1)/>'))).body.code).toBe('IMAGE_INVALID');
      expect(
        (
          await put(
            await sharp({ create: { width: 50, height: 50, channels: 3, background: '#888' } })
              .jpeg()
              .toBuffer(),
          )
        ).body.code,
      ).toBe('IMAGE_TOO_SMALL');
      const missing = await put(null);
      expect(missing.status).toBe(400);
      expect(missing.body.code).toBe('FILE_REQUIRED');
      expect(
        (
          await http(ctx)
            .put(`${API}/persons/${person.body.id}/photo`)
            .set(bearer(w.tokens.approver))
            .attach('file', await portraitJpeg(), 'p.jpg')
        ).status,
      ).toBe(403);
      expect(
        (await http(ctx).get(`${API}/persons/${person.body.id}/photo`).set(bearer(w.tokens.hr)))
          .status,
      ).toBe(404);
    });

    it('rejects an oversized upload at the transport layer', async () => {
      const person = await create(body());
      const huge = Buffer.alloc(9 * 1024 * 1024, 1);
      const res = await http(ctx)
        .put(`${API}/persons/${person.body.id}/photo`)
        .set(bearer(w.tokens.hr))
        .attach('file', huge, 'huge.jpg');
      expect([413, 400, 500]).toContain(res.status);
      expect(res.status).not.toBe(204);
    });

    it('keeps the signature transparent and refuses a blank pad', async () => {
      const person = await create(body());
      const url = `${API}/persons/${person.body.id}/signature`;
      expect(
        (
          await http(ctx)
            .put(url)
            .set(bearer(w.tokens.hr))
            .attach('file', await signaturePng(), 'sig.png')
        ).status,
      ).toBe(204);
      const blank = await http(ctx)
        .put(url)
        .set(bearer(w.tokens.hr))
        .attach('file', await blankTransparentPng(), 'blank.png');
      expect(blank.status).toBe(422);
      expect(blank.body.code).toBe('SIGNATURE_EMPTY');
      const got = await http(ctx)
        .get(url)
        .set(bearer(w.tokens.hr))
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      expect(await sharp(got.body).metadata()).toMatchObject({ format: 'png', hasAlpha: true });
    });
  });

  describe('licence interplay', () => {
    it('blocks creating profiles beyond the limit but never blocks reads or status changes', async () => {
      const limited = await createTestApp({ UNLICENSED_PROFILE_CAP: '3' });
      try {
        const w2 = await createWorld(limited);
        const mk = (i: number) =>
          http(limited)
            .post(`${API}/persons`)
            .set(bearer(w2.tokens.hr))
            .send({
              employeeOrMemberNo: `L-${i}`,
              fullName: `Limit ${i}`,
              departmentId: w2.departmentId,
              category: 'MEMBER',
            });
        const results = [];
        for (let i = 1; i <= 5; i++) results.push(await mk(i));
        expect(results.map((r) => r.status)).toEqual([201, 201, 201, 403, 403]);
        expect(results[3]!.body.code).toBe('LICENSE_LIMIT');

        expect(
          (await http(limited).get(`${API}/persons`).set(bearer(w2.tokens.hr))).body.total,
        ).toBe(3);
        const suspend = await http(limited)
          .post(`${API}/persons/${results[0]!.body.id}/status`)
          .set(bearer(w2.tokens.hr))
          .send({ status: 'SUSPENDED' });
        expect(suspend.status).toBe(200);
        expect((await mk(6)).status).toBe(201); // the slot freed by the suspension is usable again

        // re-activating consumes a slot, so it is also bounded
        const reactivate = await http(limited)
          .post(`${API}/persons/${results[0]!.body.id}/status`)
          .set(bearer(w2.tokens.hr))
          .send({ status: 'ACTIVE' });
        expect(reactivate.status).toBe(403);
        expect(await limited.app.get(LicenseService).countActiveProfiles()).toBe(3);
      } finally {
        await limited.close();
      }
    });
  });
});
