import { designDocumentSchema } from '@670pass/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API, bearer, http, makeDepartment, makePerson, portraitJpeg } from './helpers/fixtures.js';
import { HAS_DB, createTestApp, type TestContext } from './helpers/test-app.js';
import { cardAt, createWorld, type World } from './helpers/world.js';

describe.skipIf(!HAS_DB)('settings, branding, departments and card templates', () => {
  let ctx: TestContext;
  let w: World;

  beforeAll(async () => {
    ctx = await createTestApp({ UNLICENSED_PROFILE_CAP: '1000' });
    w = await createWorld(ctx);
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const as = (role: keyof World['tokens']) => bearer(w.tokens[role]);

  describe('system settings', () => {
    it('is readable by auditors and admins, writable by admins only, and hides secrets', async () => {
      const read = await http(ctx).get(`${API}/settings`).set(as('auditor'));
      expect(read.status).toBe(200);
      expect(read.body).toMatchObject({
        defaultLanguage: 'en',
        timezone: 'Asia/Dili',
        verificationMode: 'LAN_ONLY',
        enforceStrictMakerChecker: true,
        hybridApiKeyConfigured: false,
      });
      expect((await http(ctx).get(`${API}/settings`).set(as('hr'))).status).toBe(403);
      expect(
        (await http(ctx).patch(`${API}/settings`).set(as('auditor')).send({ orgName: 'X' })).status,
      ).toBe(403);
    });

    it('applies PATCH without resetting untouched fields, and audits secret-free before/after', async () => {
      const before = (await http(ctx).get(`${API}/settings`).set(as('admin'))).body;
      const res = await http(ctx).patch(`${API}/settings`).set(as('admin')).send({
        orgName: 'Ministry of Example',
        primaryColor: '#112233',
        idNumberFormat: '{PREFIX}{YY}-{SEQ:5}',
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        orgName: 'Ministry of Example',
        primaryColor: '#112233',
        idNumberFormat: '{PREFIX}{YY}-{SEQ:5}',
      });
      expect(res.body.secondaryColor).toBe(before.secondaryColor);
      expect(res.body.defaultLanguage).toBe(before.defaultLanguage);
      expect(res.body.verificationBaseUrl).toBe(before.verificationBaseUrl);
      const audit = await ctx.prisma.auditLog.findFirstOrThrow({
        where: { action: 'SETTINGS_UPDATED', entityType: 'SystemSettings' },
        orderBy: { sequenceNo: 'desc' },
      });
      expect(audit.beforeJson).toMatchObject({ orgName: before.orgName });
      expect(audit.afterJson).toMatchObject({ orgName: 'Ministry of Example' });
      expect(
        JSON.stringify(audit, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
      ).not.toMatch(/hybridApiKey"?:"v1/);
    });

    it('the ID format change applies to the next card serial', async () => {
      const card = await cardAt(w, 'DRAFT');
      expect(card.serial).toMatch(/^670\d{2}-\d{5}$/);
      await http(ctx)
        .patch(`${API}/settings`)
        .set(as('admin'))
        .send({ idNumberFormat: '{PREFIX}-{YYYY}-{SEQ:6}', idNumberPrefix: 'tl' });
      const next = await cardAt(w, 'DRAFT');
      expect(next.serial).toMatch(/^TL-\d{4}-\d{6}$/); // prefix upper-cased, separate sequence per prefix
    });

    it('validates fields: colours, prefix, format, timezone, language, URL', async () => {
      const bad = async (body: object) =>
        (await http(ctx).patch(`${API}/settings`).set(as('admin')).send(body)).status;
      expect(await bad({ primaryColor: 'red' })).toBe(400);
      expect(await bad({ idNumberPrefix: 'way too long prefix!' })).toBe(400);
      expect(await bad({ idNumberFormat: '{PREFIX}-{YYYY}' })).toBe(400); // no sequence
      expect(await bad({ timezone: 'Mars/Olympus' })).toBe(400);
      expect(await bad({ defaultLanguage: 'xx' })).toBe(400);
      expect(await bad({ verificationBaseUrl: 'javascript:alert(1)' })).toBe(400);
      expect(await bad({ verificationBaseUrl: 'https://670pass.test.local' })).toBe(200);
      expect(await bad({ defaultLanguage: 'tet', timezone: 'Asia/Dili' })).toBe(200);
      await http(ctx).patch(`${API}/settings`).set(as('admin')).send({ defaultLanguage: 'en' });
    });
  });

  describe('branding', () => {
    it('serves public branding to the (unauthenticated) login page', async () => {
      const res = await http(ctx).get(`${API}/branding`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        primaryColor: '#112233',
        languages: ['en', 'tet', 'pt', 'id'],
        defaultLanguage: 'en',
      });
      expect(res.body).not.toHaveProperty('hybridPublicEndpoint');
      expect((await http(ctx).get(`${API}/branding/logo`)).status).toBe(404);
    });

    it('stores an uploaded logo re-encoded as PNG, public and cacheable, and removes it on delete', async () => {
      const wide = await sharp({
        create: { width: 2000, height: 600, channels: 4, background: '#0B4F5C' },
      })
        .png()
        .toBuffer();
      expect(
        (await http(ctx).put(`${API}/settings/logo`).set(as('hr')).attach('file', wide, 'logo.png'))
          .status,
      ).toBe(403);
      const up = await http(ctx)
        .put(`${API}/settings/logo`)
        .set(as('admin'))
        .attach('file', wide, 'logo.png');
      expect(up.status).toBe(200);
      expect(up.body.logoUrl).toMatch(/^\/api\/v1\/branding\/logo\?v=\d+$/);

      const png = await http(ctx)
        .get(`${API}/branding/logo`)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      expect(png.headers['content-type']).toBe('image/png');
      expect(png.headers['cache-control']).toBe('public, max-age=300');
      expect((await sharp(png.body).metadata()).width).toBe(512);

      expect(
        (
          await http(ctx)
            .put(`${API}/settings/favicon`)
            .set(as('admin'))
            .attach('file', Buffer.from('<svg/>'), 'x.svg')
        ).status,
      ).toBe(422);
      expect(
        (
          await http(ctx)
            .put(`${API}/settings/banner`)
            .set(as('admin'))
            .attach('file', wide, 'x.png')
        ).status,
      ).toBe(400);
      expect((await http(ctx).delete(`${API}/settings/logo`).set(as('admin'))).status).toBe(200);
      expect((await http(ctx).get(`${API}/branding/logo`)).status).toBe(404);
      expect((await http(ctx).get(`${API}/branding`)).body.logoUrl).toBeNull();
    });
  });

  describe('departments', () => {
    it('builds a tree, localises names and prevents cycles', async () => {
      const mk = (body: object, role: keyof World['tokens'] = 'admin') =>
        http(ctx).post(`${API}/departments`).set(as(role)).send(body);
      const root = await mk({
        code: 'ROOT',
        name: 'Headquarters',
        names: { tet: 'Sede Prinsipál', pt: 'Sede' },
      });
      expect(root.status).toBe(201);
      expect(root.body.names).toEqual({ tet: 'Sede Prinsipál', pt: 'Sede' });
      const child = await mk({ code: 'OPS', name: 'Operations', parentId: root.body.id });
      const grand = await mk({ code: 'FIELD', name: 'Field Office', parentId: child.body.id });
      expect((await mk({ code: 'ROOT', name: 'Dup' })).body.code).toBe('DEPARTMENT_CODE_TAKEN');
      expect((await mk({ code: 'BAD CODE!', name: 'x' })).status).toBe(400);
      expect((await mk({ code: 'X1', name: 'x' }, 'hr')).status).toBe(403);

      const tree = (await http(ctx).get(`${API}/departments/tree`).set(as('hr'))).body as Array<{
        code: string;
        children: Array<{ code: string; children: unknown[] }>;
      }>;
      const hq = tree.find((d) => d.code === 'ROOT')!;
      expect(hq.children.map((c) => c.code)).toEqual(['OPS']);
      expect(hq.children[0]!.children).toHaveLength(1);

      const cycle = await http(ctx)
        .patch(`${API}/departments/${root.body.id}`)
        .set(as('admin'))
        .send({ parentId: grand.body.id });
      expect(cycle.status).toBe(422);
      expect(cycle.body.code).toBe('DEPARTMENT_CYCLE');
      expect(
        (
          await http(ctx)
            .patch(`${API}/departments/${root.body.id}`)
            .set(as('admin'))
            .send({ parentId: root.body.id })
        ).body.code,
      ).toBe('DEPARTMENT_CYCLE');
      const moved = await http(ctx)
        .patch(`${API}/departments/${grand.body.id}`)
        .set(as('admin'))
        .send({ parentId: root.body.id, name: 'Field Office East' });
      expect(moved.body).toMatchObject({ parentId: root.body.id, name: 'Field Office East' });
    });

    it('refuses to delete a department that has sub-units or people', async () => {
      const parent = (
        await http(ctx)
          .post(`${API}/departments`)
          .set(as('admin'))
          .send({ code: 'P1', name: 'Parent' })
      ).body;
      const child = (
        await http(ctx)
          .post(`${API}/departments`)
          .set(as('admin'))
          .send({ code: 'C1', name: 'Child', parentId: parent.id })
      ).body;
      const withKids = await http(ctx).delete(`${API}/departments/${parent.id}`).set(as('admin'));
      expect(withKids.status).toBe(409);
      expect(withKids.body.code).toBe('DEPARTMENT_HAS_CHILDREN');
      await makePerson(ctx, child.id);
      expect(
        (await http(ctx).delete(`${API}/departments/${child.id}`).set(as('admin'))).body.code,
      ).toBe('DEPARTMENT_IN_USE');
      const empty = await makeDepartment(ctx, 'Empty');
      expect(
        (await http(ctx).delete(`${API}/departments/${empty.id}`).set(as('admin'))).status,
      ).toBe(204);
      const list = (await http(ctx).get(`${API}/departments`).set(as('approver'))).body as Array<{
        id: string;
        personCount: number;
      }>;
      expect(list.find((d) => d.id === child.id)?.personCount).toBe(1);
    });
  });

  describe('card templates', () => {
    const design = (text = '{{fullName}}') => ({
      layers: [
        { id: 'name', type: 'text', text, xMm: 5, yMm: 5, widthMm: 50, heightMm: 8 },
        { id: 'photo', type: 'photo', xMm: 5, yMm: 15, widthMm: 24, heightMm: 30 },
      ],
    });
    const payload = (over: object = {}) => ({
      name: `Template ${Math.random()}`,
      category: 'VIP',
      orientation: 'LANDSCAPE',
      frontDesign: design(),
      backDesign: design('BACK'),
      ...over,
    });

    it('creates a template with exact CR80 geometry and validates the design document', async () => {
      const res = await http(ctx)
        .post(`${API}/templates`)
        .set(as('admin'))
        .send(payload({ orientation: 'PORTRAIT' }));
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        widthMm: 53.98,
        heightMm: 85.6,
        dpi: 300,
        version: 1,
        orientation: 'PORTRAIT',
      });
      expect(designDocumentSchema.parse(res.body.frontDesign).layers).toHaveLength(2);

      const bad = await http(ctx)
        .post(`${API}/templates`)
        .set(as('admin'))
        .send(
          payload({
            frontDesign: {
              layers: [{ id: 'x', type: 'video', xMm: 0, yMm: 0, widthMm: 1, heightMm: 1 }],
            },
          }),
        );
      expect(bad.status).toBe(400);
      const dup = await http(ctx)
        .post(`${API}/templates`)
        .set(as('admin'))
        .send(payload({ frontDesign: { layers: [design().layers[0], design().layers[0]] } }));
      expect(dup.status).toBe(400);
      expect((await http(ctx).post(`${API}/templates`).set(as('hr')).send(payload())).status).toBe(
        403,
      );
      expect((await http(ctx).get(`${API}/templates`).set(as('hr'))).status).toBe(200);
    });

    it('bumps the version only when the design changes and keeps one default per category', async () => {
      const a = (
        await http(ctx)
          .post(`${API}/templates`)
          .set(as('admin'))
          .send(payload({ category: 'CONTRACT', isDefault: true }))
      ).body;
      expect(a.isDefault).toBe(true);
      const renamed = await http(ctx)
        .patch(`${API}/templates/${a.id}`)
        .set(as('admin'))
        .send({ name: 'Renamed' });
      expect(renamed.body).toMatchObject({ name: 'Renamed', version: 1 });
      const redesigned = await http(ctx)
        .patch(`${API}/templates/${a.id}`)
        .set(as('admin'))
        .send({ frontDesign: design('NEW') });
      expect(redesigned.body.version).toBe(2);

      const b = (
        await http(ctx)
          .post(`${API}/templates`)
          .set(as('admin'))
          .send(payload({ category: 'CONTRACT', isDefault: true }))
      ).body;
      const all = (await http(ctx).get(`${API}/templates?category=CONTRACT`).set(as('hr')))
        .body as Array<{ id: string; isDefault: boolean }>;
      expect(all.filter((t) => t.isDefault).map((t) => t.id)).toEqual([b.id]);

      const off = await http(ctx)
        .patch(`${API}/templates/${b.id}`)
        .set(as('admin'))
        .send({ isActive: false });
      expect(off.body).toMatchObject({ isActive: false, isDefault: false }); // an inactive template cannot stay default
      expect(
        (await http(ctx).get(`${API}/templates?active=false`).set(as('hr'))).body.some(
          (t: { id: string }) => t.id === b.id,
        ),
      ).toBe(true);
    });

    it('new cards pick up the default template; with none available creation fails cleanly', async () => {
      await ctx.prisma.cardTemplate.updateMany({
        where: { category: 'MEMBER' },
        data: { isDefault: false },
      });
      const person = await makePerson(ctx, w.departmentId, { category: 'MEMBER' });
      const res = await http(ctx).post(`${API}/cards`).set(as('hr')).send({ personId: person.id });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('TEMPLATE_NOT_FOUND');
    });

    it('deletes unused templates, deactivates ones that issued cards use', async () => {
      const unused = (await http(ctx).post(`${API}/templates`).set(as('admin')).send(payload()))
        .body;
      expect(
        (await http(ctx).delete(`${API}/templates/${unused.id}`).set(as('admin'))).body,
      ).toEqual({ deleted: true, deactivated: false });
      expect((await http(ctx).get(`${API}/templates/${unused.id}`).set(as('hr'))).status).toBe(404);

      const card = await cardAt(w, 'DRAFT');
      const row = await ctx.prisma.idCard.findUniqueOrThrow({ where: { id: card.cardId } });
      const res = await http(ctx).delete(`${API}/templates/${row.templateId}`).set(as('admin'));
      expect(res.body).toEqual({ deleted: false, deactivated: true });
      expect(
        (await ctx.prisma.cardTemplate.findUniqueOrThrow({ where: { id: row.templateId } }))
          .isActive,
      ).toBe(false);
    });

    it('image layers must reference uploaded assets', async () => {
      const missing = await http(ctx)
        .post(`${API}/templates`)
        .set(as('admin'))
        .send(
          payload({
            frontDesign: {
              layers: [
                {
                  id: 'logo',
                  type: 'image',
                  assetKey: 'assets/00000000-0000-4000-8000-000000000000.png',
                  xMm: 1,
                  yMm: 1,
                  widthMm: 10,
                  heightMm: 10,
                },
              ],
            },
          }),
        );
      expect(missing.status).toBe(422);
      expect(missing.body.code).toBe('TEMPLATE_ASSET_MISSING');
      const traversal = await http(ctx)
        .post(`${API}/templates`)
        .set(as('admin'))
        .send(
          payload({
            frontDesign: {
              layers: [
                {
                  id: 'logo',
                  type: 'image',
                  assetKey: '../../etc/passwd',
                  xMm: 1,
                  yMm: 1,
                  widthMm: 10,
                  heightMm: 10,
                },
              ],
            },
          }),
        );
      expect(traversal.status).toBe(422);

      const asset = await http(ctx)
        .post(`${API}/templates/assets`)
        .set(as('admin'))
        .attach('file', await portraitJpeg(400, 300), 'logo.jpg');
      expect(asset.status).toBe(201);
      expect(asset.body.key).toMatch(/^assets\/[0-9a-f-]{36}\.png$/);
      const ok = await http(ctx)
        .post(`${API}/templates`)
        .set(as('admin'))
        .send(
          payload({
            frontDesign: {
              layers: [
                {
                  id: 'logo',
                  type: 'image',
                  assetKey: asset.body.key,
                  xMm: 1,
                  yMm: 1,
                  widthMm: 10,
                  heightMm: 10,
                },
              ],
            },
          }),
        );
      expect(ok.status).toBe(201);
      const name = (asset.body.key as string).split('/')[1];
      expect(
        (await http(ctx).get(`${API}/templates/assets/${name}`).set(as('hr'))).headers[
          'content-type'
        ],
      ).toBe('image/png');
      expect(
        (await http(ctx).get(`${API}/templates/assets/..%2F..%2Fsecret.png`).set(as('hr'))).status,
      ).toBe(404);
    });
  });
});
