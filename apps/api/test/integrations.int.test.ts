import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KV_STORE } from '../src/common/kv/kv-store.js';
import {
  LDAP_DIRECTORY,
  type LdapDirectory,
  type LdapEntry,
  type LdapRuntimeConfig,
} from '../src/integrations/ldap/ldap-directory.js';
import { JobsService } from '../src/jobs/jobs.service.js';
import { JOB_DISPATCHER, RecordingJobDispatcher } from '../src/jobs/job-dispatcher.js';
import { API, bearer, http } from './helpers/fixtures.js';
import { HAS_DB, createTestApp, type TestContext } from './helpers/test-app.js';
import { cardAt, createWorld, statusOf, type World } from './helpers/world.js';

class FakeDirectory implements LdapDirectory {
  entries: LdapEntry[] = [];
  failWith: Error | null = null;
  lastConfig: LdapRuntimeConfig | null = null;

  async fetchUsers(
    config: LdapRuntimeConfig,
    onEntry: (e: LdapEntry) => Promise<void> | void,
  ): Promise<number> {
    this.lastConfig = config;
    if (this.failWith) throw this.failWith;
    for (const e of this.entries) await onEntry(e);
    return this.entries.length;
  }

  async test(config: LdapRuntimeConfig): Promise<{ sampleCount: number }> {
    this.lastConfig = config;
    if (this.failWith) throw this.failWith;
    return { sampleCount: Math.min(this.entries.length, 10) };
  }
}

describe.skipIf(!HAS_DB)('integrations: API keys, signed webhook receiver, LDAP sync', () => {
  let ctx: TestContext;
  let w: World;
  const directory = new FakeDirectory();

  beforeAll(async () => {
    ctx = await createTestApp(
      { UNLICENSED_PROFILE_CAP: '1000' },
      { configure: (b) => b.overrideProvider(LDAP_DIRECTORY).useValue(directory) },
    );
    w = await createWorld(ctx);
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const as = (role: keyof World['tokens']) => bearer(w.tokens[role]);
  const createKey = (scopes?: string[], role: keyof World['tokens'] = 'admin') =>
    http(ctx)
      .post(`${API}/integrations/api-keys`)
      .set(as(role))
      .send({
        name: `HRIS ${Math.random().toString(36).slice(2, 6)}`,
        ...(scopes ? { scopes } : {}),
      });

  describe('API keys', () => {
    it('shows the key and signing secret exactly once and stores neither in clear', async () => {
      const res = await createKey();
      expect(res.status).toBe(201);
      expect(res.body.apiKey).toMatch(/^p670_[A-Za-z0-9]{8}_[A-Za-z0-9_-]{20,}$/);
      expect(res.body.signingSecret.length).toBeGreaterThanOrEqual(32);
      expect(res.body.scopes).toEqual(['persons:upsert', 'persons:status']);

      const row = await ctx.prisma.apiKey.findUniqueOrThrow({ where: { id: res.body.id } });
      expect(row.keyHash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.secretEncrypted).toMatch(/^v1\./);
      expect(JSON.stringify(row)).not.toContain(res.body.apiKey);
      expect(JSON.stringify(row)).not.toContain(res.body.signingSecret);

      const list = await http(ctx).get(`${API}/integrations/api-keys`).set(as('auditor'));
      expect(list.status).toBe(200);
      const text = JSON.stringify(list.body);
      expect(text).not.toContain(res.body.apiKey);
      expect(text).not.toContain(res.body.signingSecret);
      expect(list.body.find((k: { id: string }) => k.id === res.body.id)).toMatchObject({
        prefix: row.prefix,
        revokedAt: null,
      });
    });

    it('is restricted to integration managers and validates scopes', async () => {
      expect((await createKey(undefined, 'hr')).status).toBe(403);
      expect((await createKey(undefined, 'auditor')).status).toBe(403);
      expect((await createKey(['persons:delete'])).status).toBe(400);
      expect(
        (await http(ctx).post(`${API}/integrations/api-keys`).set(as('admin')).send({ name: '' }))
          .status,
      ).toBe(400);
    });

    it('revokes keys (idempotently) and audits both events without secrets', async () => {
      const key = (await createKey()).body;
      expect(
        (await http(ctx).delete(`${API}/integrations/api-keys/${key.id}`).set(as('admin'))).status,
      ).toBe(204);
      expect(
        (await http(ctx).delete(`${API}/integrations/api-keys/${key.id}`).set(as('admin'))).status,
      ).toBe(204);
      expect(
        (
          await http(ctx)
            .delete(`${API}/integrations/api-keys/3f2b8c1e-5a47-4d9b-8e21-0c6f7a9d1b34`)
            .set(as('admin'))
        ).status,
      ).toBe(404);
      const events = (await ctx.prisma.auditLog.findMany({ where: { entityId: key.id } })).map(
        (a) => (a.afterJson as { event: string }).event,
      );
      expect(events).toEqual(['API_KEY_CREATED', 'API_KEY_REVOKED']);
      const trail = JSON.stringify(
        await ctx.prisma.auditLog.findMany({ where: { entityId: key.id } }),
        (_k, v) => (typeof v === 'bigint' ? v.toString() : v),
      );
      expect(trail).not.toContain(key.signingSecret);
      expect(trail).not.toContain(key.apiKey);
    });
  });

  describe('signed inbound webhook (HRIS / CRM)', () => {
    let key: { id: string; apiKey: string; signingSecret: string; prefix: string };
    let deptCode: string;
    const nowSec = () => Math.floor(Date.now() / 1000);
    const sign = (secret: string, ts: number | string, body: string) =>
      createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
    const send = (
      path: string,
      payload: object | string,
      opts: { key?: typeof key; ts?: number; signature?: string; apiKey?: string | null } = {},
    ) => {
      const k = opts.key ?? key;
      const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
      const ts = opts.ts ?? nowSec();
      const req = http(ctx)
        .post(`${API}/integrations/persons/${path}`)
        .set('content-type', 'application/json');
      if (opts.apiKey !== null) req.set('x-api-key', opts.apiKey ?? k.apiKey);
      return req
        .set('x-timestamp', String(ts))
        .set('x-signature', opts.signature ?? sign(k.signingSecret, ts, body))
        .send(body);
    };
    const person = (over: object = {}) => ({
      externalId: `HR-${Math.random().toString(36).slice(2, 10)}`,
      employeeOrMemberNo: `W-${Math.random().toString(36).slice(2, 10)}`,
      fullName: 'Webhook Person',
      departmentCode: deptCode,
      category: 'PERMANENT_STAFF',
      ...over,
    });

    beforeAll(async () => {
      key = { ...(await createKey()).body } as typeof key;
      key.prefix = (await ctx.prisma.apiKey.findUniqueOrThrow({ where: { id: key.id } })).prefix;
      deptCode = (await ctx.prisma.department.findUniqueOrThrow({ where: { id: w.departmentId } }))
        .code;
    });

    it('accepts a correctly signed request, creates the person and attributes the audit entry to the key', async () => {
      const payload = person({ email: 'hook@example.org', bloodType: 'A-' });
      const res = await send('upsert', payload);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ action: 'CREATED', status: 'ACTIVE', revokedCards: 0 });
      const row = await ctx.prisma.person.findUniqueOrThrow({ where: { id: res.body.personId } });
      expect(row).toMatchObject({
        syncSource: 'API_WEBHOOK',
        email: 'hook@example.org',
        externalId: payload.externalId,
      });
      const audit = await ctx.prisma.auditLog.findFirstOrThrow({
        where: { action: 'PERSON_CREATED', entityId: row.id },
      });
      expect(audit).toMatchObject({ actorUserId: null, actorUsername: `api-key:${key.prefix}` });
      const log = await ctx.prisma.syncLog.findFirstOrThrow({
        where: { source: 'API_WEBHOOK' },
        orderBy: { startedAt: 'desc' },
      });
      expect(log).toMatchObject({ status: 'SUCCESS', createdCount: 1 });
    });

    it('updates the same person on the next call (matched by external id)', async () => {
      const payload = person();
      await send('upsert', payload);
      const res = await send('upsert', {
        ...payload,
        fullName: 'Renamed By HRIS',
        titleOrRank: 'Head of Unit',
      });
      expect(res.body).toMatchObject({ action: 'UPDATED' });
      expect(
        await ctx.prisma.person.findUniqueOrThrow({ where: { externalId: payload.externalId } }),
      ).toMatchObject({ fullName: 'Renamed By HRIS', titleOrRank: 'Head of Unit' });
      // (a different timestamp makes it a distinct signed request; byte-identical ones count as replays)
      const same = await send(
        'upsert',
        { ...payload, fullName: 'Renamed By HRIS', titleOrRank: 'Head of Unit' },
        { ts: nowSec() + 1 },
      );
      expect(same.body.action).toBe('UNCHANGED');
    });

    it('rejects every kind of bad authentication with the right code', async () => {
      const payload = person();
      const body = JSON.stringify(payload);
      const ts = nowSec();
      expect((await send('upsert', payload, { apiKey: null })).body.code).toBe('API_KEY_INVALID');
      expect(
        (await send('upsert', payload, { apiKey: 'p670_XXXXXXXX_not-a-real-key-at-all-0000' })).body
          .code,
      ).toBe('API_KEY_INVALID');
      expect((await send('upsert', payload, { apiKey: 'garbage' })).body.code).toBe(
        'API_KEY_INVALID',
      );
      const wrongSig = await send('upsert', payload, {
        signature: sign('wrong-secret', ts, body),
        ts,
      });
      expect(wrongSig.status).toBe(401);
      expect(wrongSig.body.code).toBe('HMAC_INVALID');
      expect((await send('upsert', payload, { signature: 'zz' })).body.code).toBe('HMAC_INVALID');
      expect((await send('upsert', payload, { signature: '' })).body.code).toBe('HMAC_INVALID');
      expect((await send('upsert', payload, { ts: nowSec() - 3_600 })).body.code).toBe(
        'TIMESTAMP_SKEW',
      );
      expect((await send('upsert', payload, { ts: nowSec() + 3_600 })).body.code).toBe(
        'TIMESTAMP_SKEW',
      );
      // a signature made for different bytes (even just whitespace) is invalid
      const spaced = JSON.stringify(payload, null, 2);
      expect(
        (await send('upsert', spaced, { signature: sign(key.signingSecret, ts, body), ts })).body
          .code,
      ).toBe('HMAC_INVALID');
      expect(await ctx.prisma.person.count({ where: { externalId: payload.externalId } })).toBe(0);
    });

    it('rejects a replayed request (each signature is accepted once)', async () => {
      const payload = person();
      const body = JSON.stringify(payload);
      const ts = nowSec();
      const signature = sign(key.signingSecret, ts, body);
      expect((await send('upsert', body, { ts, signature })).status).toBe(200);
      const replay = await send('upsert', body, { ts, signature });
      expect(replay.status).toBe(401);
      expect(replay.body.code).toBe('REPLAYED_REQUEST');
    });

    it('a revoked key stops working at once, and keys are scoped', async () => {
      const readOnly = (await createKey(['persons:status'])).body;
      const denied = await send('upsert', person(), { key: readOnly });
      expect(denied.status).toBe(403);
      expect(denied.body.code).toBe('API_SCOPE_DENIED');

      const victim = (await createKey()).body;
      expect((await send('upsert', person(), { key: victim })).status).toBe(200);
      await http(ctx).delete(`${API}/integrations/api-keys/${victim.id}`).set(as('admin'));
      expect((await send('upsert', person(), { key: victim })).body.code).toBe('API_KEY_INVALID');
    });

    it('validates the payload and the department code', async () => {
      const bad = await send('upsert', person({ email: 'nope', category: 'ASTRONAUT' }));
      expect(bad.status).toBe(400);
      expect(bad.body.details.map((d: { path: string }) => d.path).sort()).toEqual([
        'category',
        'email',
      ]);
      expect((await send('upsert', person({ externalId: undefined }))).status).toBe(400); // externalId is mandatory for machines
      const unknownDept = await send('upsert', person({ departmentCode: 'NOPE' }));
      expect(unknownDept.status).toBe(422);
      expect(unknownDept.body.code).toBe('DEPARTMENT_UNKNOWN');
      const failedLog = await ctx.prisma.syncLog.findFirstOrThrow({
        where: { source: 'API_WEBHOOK', status: 'FAILED' },
        orderBy: { startedAt: 'desc' },
      });
      expect(failedLog.failedCount).toBe(1);
    });

    it('a status change from the HR system revokes the person’s cards and queues the verifier update', async () => {
      const card = await cardAt(w, 'ISSUED');
      const p = await ctx.prisma.person.update({
        where: { id: card.personId },
        data: { externalId: `HR-${Date.now()}` },
      });
      const jobs = ctx.app.get<RecordingJobDispatcher>(JOB_DISPATCHER);
      jobs.clear();
      await ctx.prisma.systemSettings.update({
        where: { id: 1 },
        data: {
          verificationMode: 'HYBRID_PUBLIC',
          hybridPublicEndpoint: 'https://verify.example.org',
          hybridApiKeyEncrypted: 'v1.a.b.c',
        },
      });

      const res = await send('status', {
        externalId: p.externalId,
        status: 'RESIGNED',
        reason: 'Resigned 2026-12-01',
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ personId: p.id, status: 'RESIGNED', revokedCards: 1 });
      expect(await statusOf(ctx, card.cardId)).toBe('REVOKED');
      expect(jobs.take('hybrid-push')).toHaveLength(1);
      await ctx.prisma.systemSettings.update({
        where: { id: 1 },
        data: {
          verificationMode: 'LAN_ONLY',
          hybridPublicEndpoint: null,
          hybridApiKeyEncrypted: null,
        },
      });

      expect(
        (await send('status', { employeeOrMemberNo: 'NOBODY', status: 'RETIRED' })).body.code,
      ).toBe('PERSON_NOT_FOUND');
      expect((await send('status', { status: 'RETIRED' })).status).toBe(400); // an identifier is required
    });

    it('upsert with a leaving status also revokes cards (create-or-update in one call)', async () => {
      const card = await cardAt(w, 'ISSUED');
      const p = await ctx.prisma.person.findUniqueOrThrow({ where: { id: card.personId } });
      const res = await send(
        'upsert',
        person({
          externalId: `HR-${Date.now()}-s`,
          employeeOrMemberNo: p.employeeOrMemberNo,
          fullName: p.fullName,
          status: 'SUSPENDED',
        }),
      );
      expect(res.body).toMatchObject({ action: 'UPDATED', status: 'SUSPENDED', revokedCards: 1 });
      expect(await statusOf(ctx, card.cardId)).toBe('REVOKED');
    });
  });

  describe('LDAP / Active Directory', () => {
    const config = (over: object = {}) => ({
      host: 'ad.example.org',
      port: 636,
      baseDn: 'dc=example,dc=org',
      bindDn: 'cn=svc,dc=example,dc=org',
      bindPassword: 'Sup3r-Secret-Bind-Pw',
      enabled: true,
      schedule: '30 1 * * *',
      ...over,
    });
    const put = (body: object, role: keyof World['tokens'] = 'admin') =>
      http(ctx).put(`${API}/integrations/ldap`).set(as(role)).send(body);
    const sync = (dryRun?: boolean) =>
      http(ctx)
        .post(`${API}/integrations/ldap/sync`)
        .set(as('admin'))
        .send(dryRun === undefined ? {} : { dryRun });
    const entry = (n: number, over: LdapEntry = {}): LdapEntry => ({
      dn: `cn=user${n},dc=example,dc=org`,
      objectGUID: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
      employeeID: `LD-${n}`,
      displayName: `Directory User ${n}`,
      title: 'Analyst',
      department: 'Finance',
      mail: `user${n}@example.org`,
      telephoneNumber: '+67077000000',
      ...over,
    });

    it('stores the connector with an encrypted, write-only bind password and schedules the cron', async () => {
      expect((await put(config(), 'hr')).status).toBe(403);
      expect((await put(config({ bindPassword: undefined }))).status).toBe(422); // first save needs a password
      expect((await put(config({ host: '' }))).status).toBe(400);
      expect((await put(config({ schedule: undefined, port: 99999 }))).status).toBe(400);

      const res = await put(config());
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        host: 'ad.example.org',
        port: 636,
        useLdaps: true,
        verifyCertificate: true,
        bindPasswordConfigured: true,
        missingPolicy: 'IGNORE',
        defaultCategory: 'PERMANENT_STAFF',
      });
      expect(JSON.stringify(res.body)).not.toContain('Sup3r-Secret');

      const row = await ctx.prisma.integrationConnector.findFirstOrThrow({
        where: { type: 'LDAP' },
      });
      expect(row.secretEncrypted).toMatch(/^v1\./);
      expect(JSON.stringify(row)).not.toContain('Sup3r-Secret');
      const got = await http(ctx).get(`${API}/integrations/ldap`).set(as('auditor'));
      expect(got.body.bindPasswordConfigured).toBe(true);
      expect(JSON.stringify(got.body)).not.toContain('Sup3r-Secret');

      const dispatcher = ctx.app.get<RecordingJobDispatcher>(JOB_DISPATCHER);
      expect(dispatcher.schedules.get('ldap-sync')).toMatchObject({
        name: 'ldap-sync',
        options: { cron: '30 1 * * *', timezone: 'Asia/Dili' },
      });

      const keep = await put(config({ bindPassword: undefined, host: 'ad2.example.org' })); // omit → keep stored password
      expect(keep.status).toBe(200);
      await sync(true);
      expect(directory.lastConfig).toMatchObject({
        host: 'ad2.example.org',
        bindPassword: 'Sup3r-Secret-Bind-Pw',
      });

      await put(config({ bindPassword: undefined, enabled: false }));
      expect(dispatcher.schedules.has('ldap-sync')).toBe(false); // disabling removes the schedule
      await put(config({ bindPassword: undefined }));
      expect(dispatcher.schedules.has('ldap-sync')).toBe(true);
      const audit = JSON.stringify(
        await ctx.prisma.auditLog.findMany({
          where: { action: 'INTEGRATION_UPDATED', entityType: 'IntegrationConnector' },
        }),
        (_k, v) => (typeof v === 'bigint' ? v.toString() : v),
      );
      expect(audit).not.toContain('Sup3r-Secret');
    });

    it('tests the connection and reports failures in a controlled way', async () => {
      directory.entries = [entry(1), entry(2)];
      directory.failWith = null;
      const ok = await http(ctx).post(`${API}/integrations/ldap/test`).set(as('admin')).send({});
      expect(ok.body).toEqual({ ok: true, sampleCount: 2 });
      directory.failWith = new Error('Invalid credentials (49)');
      const bad = await http(ctx).post(`${API}/integrations/ldap/test`).set(as('admin')).send({});
      expect(bad.status).toBe(422);
      expect(bad.body.code).toBe('LDAP_CONNECTION_FAILED');
      expect(JSON.stringify(bad.body.details)).toContain('Invalid credentials');
      directory.failWith = null;
      expect(
        (await http(ctx).post(`${API}/integrations/ldap/test`).set(as('hr')).send({})).status,
      ).toBe(403);
    });

    it('dry-runs by default and only reports', async () => {
      directory.entries = [
        entry(10),
        entry(11),
        entry(12, { employeeID: '' }),
        entry(13, { mail: 'not-an-email' }),
      ];
      const before = await ctx.prisma.person.count();
      const res = await sync();
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        dryRun: true,
        fetched: 4,
        created: 2,
        failed: 2,
        suspended: 0,
      });
      expect(res.body.errors.map((e: { key: string }) => e.key).sort()).toEqual([
        'errors.ldapMissingEmployeeNo',
        'validation.invalidEmail',
      ]);
      expect(await ctx.prisma.person.count()).toBe(before);
      expect(await ctx.prisma.department.count({ where: { name: 'Finance' } })).toBe(1); // nothing auto-created in a dry run
    });

    it('creates people, auto-creates departments and links the directory GUID as external id', async () => {
      directory.entries = [
        entry(20),
        entry(21, { department: 'Human Resources' }),
        entry(22, { department: 'human resources' }),
      ];
      const res = await sync(false);
      expect(res.body).toMatchObject({ dryRun: false, fetched: 3, created: 3, failed: 0 });
      const p = await ctx.prisma.person.findUniqueOrThrow({
        where: { employeeOrMemberNo: 'LD-20' },
        include: { department: true },
      });
      expect(p).toMatchObject({
        fullName: 'Directory User 20',
        syncSource: 'LDAP',
        externalId: '00000000-0000-4000-8000-000000000020',
        category: 'PERMANENT_STAFF',
        email: 'user20@example.org',
      });
      expect(p.department.id).toBe(w.departmentId); // matched the existing "Finance"
      const hr = await ctx.prisma.department.findMany({
        where: { name: { equals: 'Human Resources', mode: 'insensitive' } },
      });
      expect(hr).toHaveLength(1); // the two spellings share one auto-created department
      expect(hr[0]!.code).toBe('HUMAN-RESOURCES');
      expect(await ctx.prisma.auditLog.count({ where: { action: 'PERSON_SYNCED' } })).toBe(1);
      const log = await ctx.prisma.syncLog.findUniqueOrThrow({ where: { id: res.body.syncLogId } });
      expect(log).toMatchObject({ source: 'LDAP', status: 'SUCCESS', createdCount: 3 });
      expect(
        (await ctx.prisma.integrationConnector.findFirstOrThrow({ where: { type: 'LDAP' } }))
          .lastRunAt,
      ).not.toBeNull();
    });

    it('is idempotent and applies later directory changes', async () => {
      directory.entries = [
        entry(20),
        entry(21, { department: 'Human Resources' }),
        entry(22, { department: 'human resources' }),
      ];
      expect((await sync(false)).body).toMatchObject({ created: 0, updated: 0, unchanged: 3 });
      directory.entries = [
        entry(20, { title: 'Senior Analyst' }),
        entry(21, { department: 'Human Resources' }),
        entry(22, { department: 'human resources' }),
      ];
      expect((await sync(false)).body).toMatchObject({ created: 0, updated: 1, unchanged: 2 });
      expect(
        (await ctx.prisma.person.findUniqueOrThrow({ where: { employeeOrMemberNo: 'LD-20' } }))
          .titleOrRank,
      ).toBe('Senior Analyst');
    });

    it('never suspends people who vanish from the directory unless explicitly configured', async () => {
      directory.entries = [entry(20), entry(22, { department: 'human resources' })]; // LD-21 gone
      const res = await sync(false);
      expect(res.body).toMatchObject({ suspended: 0, safetyBrake: false });
      expect(
        (await ctx.prisma.person.findUniqueOrThrow({ where: { employeeOrMemberNo: 'LD-21' } }))
          .status,
      ).toBe('ACTIVE');
    });

    it('SUSPEND policy suspends the missing person (revoking their card) — with a safety brake against mass changes', async () => {
      await put(config({ bindPassword: undefined, missingPolicy: 'SUSPEND' }));
      const card = await cardAt(w, 'ISSUED', {
        personId: (
          await ctx.prisma.person.findUniqueOrThrow({ where: { employeeOrMemberNo: 'LD-21' } })
        ).id,
      });
      directory.entries = [entry(20), entry(22, { department: 'human resources' })];
      const res = await sync(false);
      expect(res.body).toMatchObject({ suspended: 1, safetyBrake: false });
      expect(
        (await ctx.prisma.person.findUniqueOrThrow({ where: { employeeOrMemberNo: 'LD-21' } }))
          .status,
      ).toBe('SUSPENDED');
      expect(await statusOf(ctx, card.cardId)).toBe('REVOKED');

      // an empty / partial directory answer must not wipe the organisation
      directory.entries = Array.from({ length: 12 }, (_, i) => entry(100 + i));
      await sync(false);
      directory.entries = [entry(100)]; // 11 of 12 + others vanish
      const brake = await sync(false);
      expect(brake.body.safetyBrake).toBe(true);
      expect(brake.body.suspended).toBe(0);
      expect(
        brake.body.errors.some((e: { key: string }) => e.key === 'errors.ldapSafetyBrake'),
      ).toBe(true);
      expect(
        (await ctx.prisma.person.findUniqueOrThrow({ where: { employeeOrMemberNo: 'LD-105' } }))
          .status,
      ).toBe('ACTIVE');
      expect(
        (await ctx.prisma.syncLog.findUniqueOrThrow({ where: { id: brake.body.syncLogId } }))
          .status,
      ).toBe('PARTIAL');

      directory.entries = []; // total outage answer: nothing fetched → nothing suspended
      expect((await sync(false)).body).toMatchObject({ fetched: 0, suspended: 0 });
      await put(config({ bindPassword: undefined, missingPolicy: 'IGNORE' }));
    });

    it('refuses to run two synchronisations at once and releases the lock afterwards', async () => {
      const kv = ctx.app.get<{ incr(k: string, ttl: number): Promise<number> }>(KV_STORE);
      await kv.incr('ldap:sync:lock', 60); // someone else holds it
      directory.entries = [entry(300)];
      const blocked = await sync(false);
      expect(blocked.status).toBe(409);
      expect(blocked.body.code).toBe('SYNC_RUNNING');
      await ctx.app.get<{ del(k: string): Promise<void> }>(KV_STORE).del('ldap:sync:lock');
      expect((await sync(false)).status).toBe(200);
      expect((await sync(false)).status).toBe(200); // lock released after success
      directory.failWith = new Error('connection reset');
      expect((await sync(false)).status).toBe(422);
      directory.failWith = null;
      expect((await sync(false)).status).toBe(200); // ...and after a failure
      const failed = await ctx.prisma.syncLog.findFirstOrThrow({
        where: { source: 'LDAP', status: 'FAILED' },
        orderBy: { startedAt: 'desc' },
      });
      expect(JSON.stringify(failed.errorsJson)).toContain('connection reset');
    });

    it('lists the synchronisation history, and the scheduled job runs only while enabled', async () => {
      const logs = await http(ctx).get(`${API}/integrations/sync-logs?limit=5`).set(as('auditor'));
      expect(logs.status).toBe(200);
      expect(logs.body.length).toBeLessThanOrEqual(5);
      expect(logs.body[0]).toMatchObject({
        source: expect.any(String),
        status: expect.any(String),
        startedAt: expect.any(String),
      });
      expect((await http(ctx).get(`${API}/integrations/sync-logs`).set(as('hr'))).status).toBe(403);

      const jobs = ctx.app.get(JobsService);
      directory.entries = [entry(400)];
      expect(await jobs.process('ldap-sync', {})).toMatchObject({ dryRun: false, created: 1 });
      await put(config({ bindPassword: undefined, enabled: false }));
      await expect(jobs.process('ldap-sync', {})).rejects.toMatchObject({ code: 'LDAP_DISABLED' });
    });

    it('connection test merges overrides over the SAVED settings, never over defaults', async () => {
      await put(
        config({
          bindPassword: undefined,
          port: 1389,
          useLdaps: false,
          verifyCertificate: false,
          enabled: true,
        }),
      );
      directory.entries = [entry(900)];
      await http(ctx).post(`${API}/integrations/ldap/test`).set(as('admin')).send({});
      expect(directory.lastConfig).toMatchObject({
        port: 1389,
        useLdaps: false,
        verifyCertificate: false,
        bindPassword: 'Sup3r-Secret-Bind-Pw',
      });
      await http(ctx)
        .post(`${API}/integrations/ldap/test`)
        .set(as('admin'))
        .send({ host: 'other.example.org' });
      expect(directory.lastConfig).toMatchObject({
        host: 'other.example.org',
        port: 1389,
        useLdaps: false,
      });
      expect(
        (
          await http(ctx)
            .post(`${API}/integrations/ldap/test`)
            .set(as('admin'))
            .send({ port: 'abc' })
        ).status,
      ).toBe(400);
    });

    it('applies the licence budget to directory imports', async () => {
      const limited = await createTestApp(
        { UNLICENSED_PROFILE_CAP: '2' },
        { configure: (b) => b.overrideProvider(LDAP_DIRECTORY).useValue(directory) },
      );
      try {
        const w2 = await createWorld(limited);
        await http(limited)
          .put(`${API}/integrations/ldap`)
          .set(bearer(w2.tokens.admin))
          .send(config());
        directory.entries = [entry(500), entry(501), entry(502), entry(503)];
        const res = await http(limited)
          .post(`${API}/integrations/ldap/sync`)
          .set(bearer(w2.tokens.admin))
          .send({ dryRun: false });
        expect(res.body).toMatchObject({ created: 2, failed: 2 });
        expect(res.body.errors.every((e: { key: string }) => e.key === 'errors.licenseLimit')).toBe(
          true,
        );
      } finally {
        await limited.close();
      }
    });
  });
});
