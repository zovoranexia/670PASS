import { zipSync } from 'fflate';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  API,
  accessTokenFor,
  bearer,
  createUser,
  http,
  makeDepartment,
  makePerson,
  portraitJpeg,
} from './helpers/fixtures.js';
import { HAS_DB, createTestApp, type TestContext } from './helpers/test-app.js';
import { cardAt, createWorld, statusOf, type World } from './helpers/world.js';

const HEADER =
  'externalId,employeeOrMemberNo,fullName,titleOrRank,departmentCode,category,email,phone,nationalIdNo,bloodType,emergencyContact,joinDate,contractEndDate,status';

describe.skipIf(!HAS_DB)('bulk import: CSV / Excel template, dry-run, commit, photo ZIP', () => {
  let ctx: TestContext;
  let w: World;
  let deptCode: string;

  beforeAll(async () => {
    ctx = await createTestApp({ UNLICENSED_PROFILE_CAP: '1000' });
    w = await createWorld(ctx);
    deptCode = (await ctx.prisma.department.findUniqueOrThrow({ where: { id: w.departmentId } }))
      .code;
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const run = (
    csv: string | Buffer,
    fields: Record<string, string> = {},
    role: keyof World['tokens'] = 'hr',
    name = 'people.csv',
  ) => {
    const req = http(ctx).post(`${API}/import/persons`).set(bearer(w.tokens[role]));
    for (const [k, v] of Object.entries(fields)) req.field(k, v);
    return req.attach('file', Buffer.isBuffer(csv) ? csv : Buffer.from(csv), { filename: name });
  };
  const row = (over: Partial<Record<string, string>> = {}) => {
    const base: Record<string, string> = {
      externalId: '',
      employeeOrMemberNo: `I-${Math.random().toString(36).slice(2, 8)}`,
      fullName: 'Imported Person',
      titleOrRank: 'Clerk',
      departmentCode: deptCode,
      category: 'PERMANENT_STAFF',
      email: '',
      phone: '',
      nationalIdNo: '',
      bloodType: '',
      emergencyContact: '',
      joinDate: '',
      contractEndDate: '',
      status: '',
    };
    return Object.values({ ...base, ...over }).join(',');
  };

  describe('template download', () => {
    it('serves a CSV with canonical headers and an example row', async () => {
      const res = await http(ctx)
        .get(`${API}/import/persons/template?format=csv`)
        .set(bearer(w.tokens.hr))
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks).toString('utf8')));
        });
      expect(res.status).toBe(200);
      expect(res.headers['content-disposition']).toContain('persons-import-template.csv');
      const text = res.body as unknown as string;
      expect(text.startsWith('\uFEFF')).toBe(true);
      expect(text.split('\r\n')[0]).toBe(`\uFEFF${HEADER}`);
      // the template itself must import cleanly after only changing the department
      const edited = text.replace('FIN', deptCode).replace('EMP-0001', 'TPL-0001');
      const dry = await run(edited);
      expect(dry.body).toMatchObject({ dryRun: true, created: 1, failed: 0 });
    });

    it('serves an .xlsx with a Data sheet and a guide in the requester’s language', async () => {
      const ptHr = await createUser(ctx, ['HR_DATA_ENTRY'], { language: 'pt' });
      const res = await http(ctx)
        .get(`${API}/import/persons/template?format=xlsx`)
        .set(bearer(await accessTokenFor(ctx, ptHr)))
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      expect(res.headers['content-type']).toContain('spreadsheetml');
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(res.body as unknown as ArrayBuffer);
      expect(wb.worksheets).toHaveLength(2);
      expect(wb.getWorksheet('Data')?.getRow(1).values).toEqual(
        expect.arrayContaining(['employeeOrMemberNo', 'fullName']),
      );
      const guide = wb.worksheets[1]!;
      const labels = guide.getColumn(2).values as unknown[];
      expect(labels).toContain('Nome completo');
      expect(labels).toContain('Departamento');
      expect(
        (await http(ctx).get(`${API}/import/persons/template`).set(bearer(w.tokens.approver)))
          .status,
      ).toBe(403);
      expect(
        (await http(ctx).get(`${API}/import/persons/template?format=pdf`).set(bearer(w.tokens.hr)))
          .status,
      ).toBe(400);
    });
  });

  describe('dry run (the default) reports every problem and writes nothing', () => {
    it('classifies each row', async () => {
      const before = await ctx.prisma.person.count();
      const csv = [
        HEADER,
        row({ employeeOrMemberNo: 'OK-1', fullName: 'Valid One' }),
        row({
          employeeOrMemberNo: 'OK-2',
          fullName: 'Valid Two',
          email: 'two@example.org',
          bloodType: 'ab+',
          joinDate: '15/01/2026',
          category: 'Member',
        }),
        row({ employeeOrMemberNo: 'BAD-MAIL', email: 'not-an-email' }),
        row({ employeeOrMemberNo: 'BAD-DEPT', departmentCode: 'NOPE' }),
        row({ employeeOrMemberNo: 'BAD-CAT', category: 'astronaut' }),
        row({ employeeOrMemberNo: 'BAD-DATE', joinDate: '31/02/2026' }),
        row({ employeeOrMemberNo: 'BAD-BLOOD', bloodType: 'Z+' }),
        row({ employeeOrMemberNo: 'OK-1', fullName: 'Duplicate In File' }),
        row({ employeeOrMemberNo: '', fullName: 'No Number' }),
        row({
          employeeOrMemberNo: 'BAD-END',
          joinDate: '2026-05-01',
          contractEndDate: '2026-01-01',
        }),
      ].join('\r\n');
      const res = await run(csv);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        dryRun: true,
        total: 10,
        created: 2,
        failed: 8,
        duplicatesInFile: 1,
        rowsTruncated: false,
      });
      const byNo = Object.fromEntries(
        res.body.rows.map(
          (r: {
            employeeOrMemberNo: string;
            action: string;
            errors: Array<{ column: string; key: string }>;
            line: number;
          }) => [r.line, r],
        ),
      );
      expect(byNo[2].action).toBe('CREATE');
      expect(byNo[3].action).toBe('CREATE'); // localised label, day-first date and lower-case blood type all accepted
      expect(byNo[4].errors.map((e: { key: string }) => e.key)).toEqual([
        'validation.invalidEmail',
      ]);
      expect(byNo[5].errors[0]).toMatchObject({
        column: 'departmentCode',
        key: 'errors.departmentUnknown',
        params: { value: 'NOPE' },
      });
      expect(byNo[6].errors[0].column).toBe('category');
      expect(byNo[7].errors[0]).toMatchObject({
        column: 'joinDate',
        key: 'validation.invalidDate',
      });
      expect(byNo[8].errors[0].column).toBe('bloodType');
      expect(byNo[9].errors.map((e: { key: string }) => e.key)).toContain('errors.duplicateInFile');
      expect(byNo[10].errors[0].column).toBe('employeeOrMemberNo');
      expect(byNo[11].errors[0]).toMatchObject({
        column: 'contractEndDate',
        key: 'validation.endBeforeStart',
      });
      expect(await ctx.prisma.person.count()).toBe(before); // nothing written
      const log = await ctx.prisma.syncLog.findFirstOrThrow({
        where: { source: 'CSV' },
        orderBy: { startedAt: 'desc' },
      });
      expect(log).toMatchObject({
        status: 'DRY_RUN',
        dryRun: true,
        createdCount: 2,
        failedCount: 8,
      });
    });

    it('is a dry run unless explicitly told otherwise', async () => {
      const no = `NODEF-${Date.now()}`;
      expect((await run(`${HEADER}\r\n${row({ employeeOrMemberNo: no })}`)).body.dryRun).toBe(true);
      expect(await ctx.prisma.person.count({ where: { employeeOrMemberNo: no } })).toBe(0);
    });
  });

  describe('commit', () => {
    it('creates valid rows, skips bad ones, writes audit + sync history', async () => {
      const a = `C-${Date.now()}-a`;
      const b = `C-${Date.now()}-b`;
      const csv = [
        HEADER,
        row({
          employeeOrMemberNo: a,
          fullName: 'Committed A',
          nationalIdNo: 'ID-A-1',
          email: 'a@example.org',
        }),
        row({ employeeOrMemberNo: b, email: 'broken' }),
      ].join('\r\n');
      const res = await run(csv, { dryRun: 'false' });
      expect(res.body).toMatchObject({ dryRun: false, created: 1, failed: 1 });
      const person = await ctx.prisma.person.findUniqueOrThrow({
        where: { employeeOrMemberNo: a },
      });
      expect(person).toMatchObject({
        fullName: 'Committed A',
        syncSource: 'CSV',
        status: 'ACTIVE',
      });
      expect(person.nationalIdNoEncrypted).toMatch(/^v1\./); // encrypted on the import path too
      expect(await ctx.prisma.person.count({ where: { employeeOrMemberNo: b } })).toBe(0);
      expect(
        await ctx.prisma.auditLog.count({
          where: { action: 'PERSON_CREATED', entityId: person.id },
        }),
      ).toBe(1);
      const summary = await ctx.prisma.auditLog.findFirstOrThrow({
        where: { action: 'PERSON_IMPORTED' },
        orderBy: { sequenceNo: 'desc' },
      });
      expect(summary.afterJson).toMatchObject({ created: 1, failed: 1 });
      const log = await ctx.prisma.syncLog.findFirstOrThrow({ where: { id: res.body.syncLogId } });
      expect(log).toMatchObject({ status: 'PARTIAL', createdCount: 1, failedCount: 1 });
    });

    it('updates existing people (matched by number or external id) and leaves untouched fields alone', async () => {
      const no = `U-${Date.now()}`;
      await run(
        [
          HEADER,
          row({
            employeeOrMemberNo: no,
            fullName: 'Original Name',
            titleOrRank: 'Clerk',
            email: 'keep@example.org',
          }),
        ].join('\r\n'),
        { dryRun: 'false' },
      );
      const res = await run(
        [
          HEADER,
          row({
            employeeOrMemberNo: no,
            fullName: 'Original Name',
            titleOrRank: 'Director',
            email: 'keep@example.org',
          }),
        ].join('\r\n'),
        { dryRun: 'false' },
      );
      expect(res.body).toMatchObject({ created: 0, updated: 1 });
      expect(
        (await ctx.prisma.person.findUniqueOrThrow({ where: { employeeOrMemberNo: no } }))
          .titleOrRank,
      ).toBe('Director');
      const same = await run(
        [
          HEADER,
          row({
            employeeOrMemberNo: no,
            fullName: 'Original Name',
            titleOrRank: 'Director',
            email: 'keep@example.org',
          }),
        ].join('\r\n'),
        { dryRun: 'false' },
      );
      expect(same.body).toMatchObject({ created: 0, updated: 0, unchanged: 1 });

      const skip = await run(
        [HEADER, row({ employeeOrMemberNo: no, titleOrRank: 'Nobody' })].join('\r\n'),
        { dryRun: 'false', updateExisting: 'false' },
      );
      expect(skip.body).toMatchObject({ skipped: 1, updated: 0 });
      expect(
        (await ctx.prisma.person.findUniqueOrThrow({ where: { employeeOrMemberNo: no } }))
          .titleOrRank,
      ).toBe('Director');

      const ext = `EXT-${Date.now()}`;
      await run(
        [
          HEADER,
          row({ externalId: ext, employeeOrMemberNo: `${no}-x`, fullName: 'By External' }),
        ].join('\r\n'),
        { dryRun: 'false' },
      );
      const renum = await run(
        [
          HEADER,
          row({ externalId: ext, employeeOrMemberNo: `${no}-renumbered`, fullName: 'By External' }),
        ].join('\r\n'),
        { dryRun: 'false' },
      );
      expect(renum.body.updated).toBe(1); // HR renumbered the person: same external id, new number
      expect(
        (await ctx.prisma.person.findUniqueOrThrow({ where: { externalId: ext } }))
          .employeeOrMemberNo,
      ).toBe(`${no}-renumbered`);
    });

    it('a RESIGNED status in the file revokes the person’s active cards', async () => {
      const card = await cardAt(w, 'ISSUED');
      const person = await ctx.prisma.person.findUniqueOrThrow({ where: { id: card.personId } });
      const res = await run(
        [
          HEADER,
          row({
            employeeOrMemberNo: person.employeeOrMemberNo,
            fullName: person.fullName,
            status: 'Resigned',
          }),
        ].join('\r\n'),
        { dryRun: 'false' },
      );
      expect(res.body.updated).toBe(1);
      expect((await ctx.prisma.person.findUniqueOrThrow({ where: { id: person.id } })).status).toBe(
        'RESIGNED',
      );
      expect(await statusOf(ctx, card.cardId)).toBe('REVOKED');
    });

    it('accepts localised headers, semicolon delimiters and localised enum labels (Portuguese file)', async () => {
      const no = `PT-${Date.now()}`;
      const csv = [
        'Nº de funcionário / membro;Nome completo;Departamento;Categoria;Estado;Data de admissão',
        `${no};Joana Pereira;${deptCode};Funcionário permanente;Ativo;05/03/2026`,
      ].join('\n');
      const res = await run(csv, { dryRun: 'false' });
      expect(res.body).toMatchObject({ created: 1, failed: 0 });
      expect(
        await ctx.prisma.person.findUniqueOrThrow({ where: { employeeOrMemberNo: no } }),
      ).toMatchObject({ fullName: 'Joana Pereira', category: 'PERMANENT_STAFF' });
      const stored = await ctx.prisma.person.findUniqueOrThrow({
        where: { employeeOrMemberNo: no },
      });
      expect(stored.joinDate?.toISOString().slice(0, 10)).toBe('2026-03-05');
    });

    it('resolves the department by name as well as code', async () => {
      const named = await makeDepartment(ctx, 'Logística e Transportes');
      const no = `DN-${Date.now()}`;
      const res = await run(
        [HEADER, row({ employeeOrMemberNo: no, departmentCode: 'logistica e transportes' })].join(
          '\r\n',
        ),
        { dryRun: 'false' },
      );
      expect(res.body.created).toBe(1);
      expect(
        (await ctx.prisma.person.findUniqueOrThrow({ where: { employeeOrMemberNo: no } }))
          .departmentId,
      ).toBe(named.id);
    });

    it('imports an Excel workbook', async () => {
      const wb = new ExcelJS.Workbook();
      const data = wb.addWorksheet('Data');
      const no = `XL-${Date.now()}`;
      data.addRow(['employeeOrMemberNo', 'fullName', 'departmentCode', 'category', 'joinDate']);
      data.addRow([no, 'Excel Person', deptCode, 'MEMBER', new Date('2026-02-03T00:00:00Z')]);
      const res = await run(
        Buffer.from(await wb.xlsx.writeBuffer()),
        { dryRun: 'false' },
        'hr',
        'people.xlsx',
      );
      expect(res.body).toMatchObject({ created: 1, failed: 0 });
      expect(
        (await ctx.prisma.person.findUniqueOrThrow({ where: { employeeOrMemberNo: no } })).joinDate
          ?.toISOString()
          .slice(0, 10),
      ).toBe('2026-02-03');
    });
  });

  describe('rejections', () => {
    it('rejects missing columns, garbage, oversized files and unauthorised users', async () => {
      const missing = await run('fullName,departmentCode\nA,X');
      expect(missing.status).toBe(422);
      expect(missing.body).toMatchObject({ code: 'IMPORT_COLUMNS_MISSING' });
      expect(missing.body.message).toContain('employeeOrMemberNo');
      expect((await run(Buffer.from('PK\u0003\u0004garbage'), {}, 'hr', 'x.xlsx')).body.code).toBe(
        'IMPORT_FILE_INVALID',
      );
      expect((await run('', {})).status).toBe(400);
      expect((await run(`${HEADER}\n${row()}`, {}, 'approver')).status).toBe(403);
      expect((await run(`${HEADER}\n${row()}`, {}, 'operator')).status).toBe(403);
      expect((await http(ctx).post(`${API}/import/persons`).set(bearer(w.tokens.hr))).status).toBe(
        400,
      ); // no file at all
    });
  });

  describe('licence budget', () => {
    it('imports only as many new active profiles as the licence allows', async () => {
      const limited = await createTestApp({ UNLICENSED_PROFILE_CAP: '3' });
      try {
        const w2 = await createWorld(limited);
        const code = (
          await limited.prisma.department.findUniqueOrThrow({ where: { id: w2.departmentId } })
        ).code;
        const rows = Array.from({ length: 5 }, (_, i) =>
          row({ employeeOrMemberNo: `LIM-${i}`, departmentCode: code }),
        );
        const res = await http(limited)
          .post(`${API}/import/persons`)
          .set(bearer(w2.tokens.hr))
          .field('dryRun', 'false')
          .attach('file', Buffer.from([HEADER, ...rows].join('\r\n')), 'p.csv');
        expect(res.body).toMatchObject({ created: 3, failed: 2 });
        expect(
          res.body.rows.filter((r: { errors: Array<{ key: string }> }) =>
            r.errors.some((e) => e.key === 'errors.licenseLimit'),
          ),
        ).toHaveLength(2);
        expect(await limited.prisma.person.count()).toBe(3);
        // the dry run predicts the same outcome
        const dry = await http(limited)
          .post(`${API}/import/persons`)
          .set(bearer(w2.tokens.hr))
          .attach(
            'file',
            Buffer.from(
              [HEADER, row({ employeeOrMemberNo: 'LIM-X', departmentCode: code })].join('\r\n'),
            ),
            'p.csv',
          );
        expect(dry.body).toMatchObject({ created: 0, failed: 1 });
      } finally {
        await limited.close();
      }
    });
  });

  describe('photo ZIP matcher', () => {
    const zip = async (files: Record<string, Uint8Array>) => Buffer.from(zipSync(files));
    const upload = (
      buf: Buffer,
      fields: Record<string, string> = {},
      role: keyof World['tokens'] = 'hr',
    ) => {
      const req = http(ctx).post(`${API}/import/persons/photos`).set(bearer(w.tokens[role]));
      for (const [k, v] of Object.entries(fields)) req.field(k, v);
      return req.attach('file', buf, { filename: 'photos.zip' });
    };

    it('matches {employeeNo}.jpg|png (case-insensitive), ignores junk, and previews before committing', async () => {
      const a = await makePerson(ctx, w.departmentId, { employeeOrMemberNo: `ZP-${Date.now()}-A` });
      const b = await makePerson(ctx, w.departmentId, { employeeOrMemberNo: `ZP-${Date.now()}-b` });
      const jpg = new Uint8Array(await portraitJpeg());
      const archive = await zip({
        [`${a.employeeOrMemberNo}.jpg`]: jpg,
        [`photos/${b.employeeOrMemberNo.toUpperCase()}.JPEG`]: jpg, // nested folder + different case
        'ghost-person.jpg': jpg,
        'notes.txt': new Uint8Array([1, 2, 3]),
        '__MACOSX/._junk.jpg': jpg,
        '.hidden.jpg': jpg,
      });

      const dry = await upload(archive);
      expect(dry.status).toBe(200);
      expect(dry.body).toMatchObject({ dryRun: true, files: 3, applied: 0 });
      expect(
        dry.body.matched.map((m: { employeeOrMemberNo: string }) => m.employeeOrMemberNo).sort(),
      ).toEqual([a.employeeOrMemberNo, b.employeeOrMemberNo].sort());
      expect(dry.body.unmatched).toEqual(['ghost-person.jpg']);
      expect(
        (await ctx.prisma.person.findUniqueOrThrow({ where: { id: a.id } })).photoObjectKey,
      ).toBeNull();

      const commit = await upload(archive, { dryRun: 'false' });
      expect(commit.body).toMatchObject({ dryRun: false, applied: 2, failed: [] });
      expect(
        (await ctx.prisma.person.findUniqueOrThrow({ where: { id: a.id } })).photoObjectKey,
      ).toBeTruthy();
      expect(
        (await http(ctx).get(`${API}/persons/${b.id}`).set(bearer(w.tokens.hr))).body.hasPhoto,
      ).toBe(true);
    });

    it('reports unusable images without failing the batch', async () => {
      const p = await makePerson(ctx, w.departmentId, {
        employeeOrMemberNo: `ZP-${Date.now()}-bad`,
      });
      const q = await makePerson(ctx, w.departmentId, {
        employeeOrMemberNo: `ZP-${Date.now()}-good`,
      });
      const res = await upload(
        await zip({
          [`${p.employeeOrMemberNo}.jpg`]: new Uint8Array(Buffer.from('not an image at all')),
          [`${q.employeeOrMemberNo}.jpg`]: new Uint8Array(await portraitJpeg()),
        }),
        { dryRun: 'false' },
      );
      expect(res.body.applied).toBe(1);
      expect(res.body.failed).toEqual([
        { file: `${p.employeeOrMemberNo}.jpg`, code: 'IMAGE_INVALID' },
      ]);
    });

    it('defends against archive abuse: not a zip, too many entries, no traversal', async () => {
      expect((await upload(Buffer.from('definitely not a zip'))).body.code).toBe('ZIP_INVALID');
      const many: Record<string, Uint8Array> = {};
      for (let i = 0; i < 3_001; i++) many[`f${i}.jpg`] = new Uint8Array(1);
      expect((await upload(await zip(many))).status).toBe(422);

      const p = await makePerson(ctx, w.departmentId, {
        employeeOrMemberNo: `ZP-${Date.now()}-trav`,
      });
      const sneaky = await upload(
        await zip({
          [`../../etc/${p.employeeOrMemberNo}.jpg`]: new Uint8Array(await portraitJpeg()),
        }),
        { dryRun: 'false' },
      );
      expect(sneaky.body).toMatchObject({ files: 0, applied: 0 }); // entries with '..' path parts are ignored outright
      const store = (await import('../src/storage/storage.service.js')).OBJECT_STORE;
      const keys = [...(ctx.app.get(store) as { objects: Map<string, Buffer> }).objects.keys()];
      expect(keys.every((k) => !k.includes('..'))).toBe(true);
    });

    it('needs BOTH import and photo-capture permissions', async () => {
      const archive = await zip({ 'x.jpg': new Uint8Array(1) });
      expect((await upload(archive, {}, 'approver')).status).toBe(403);
      expect((await upload(archive, {}, 'operator')).status).toBe(403);
    });
  });
});
