/**
 * Smoke tests against REAL Redis / MinIO / LDAP servers. Each block runs only when its
 * environment variables are present (see apps/api/README.md), so the default test run needs
 * nothing but PostgreSQL.
 */
import { randomBytes } from 'node:crypto';
import { getZonedParts } from '@670pass/i18n';
import { Client } from 'ldapts';
import { Worker } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RedisKeyValueStore } from '../src/common/kv/redis-kv.js';
import { BullJobDispatcher, redisConnectionFromUrl } from '../src/jobs/bull-dispatcher.js';
import { LDAP_DIRECTORY, LdaptsDirectory } from '../src/integrations/ldap/ldap-directory.js';
import { MinioObjectStore } from '../src/storage/object-store.js';
import { StorageService } from '../src/storage/storage.service.js';
import { API, bearer, http } from './helpers/fixtures.js';
import { HAS_DB, createTestApp } from './helpers/test-app.js';
import { createWorld } from './helpers/world.js';

const env = process.env;

describe.skipIf(!env.TEST_REDIS_URL)('Redis: key-value store and BullMQ (real server)', () => {
  const url = env.TEST_REDIS_URL!;
  let kv: RedisKeyValueStore;
  let dispatcher: BullJobDispatcher;
  const prefix = `t${randomBytes(3).toString('hex')}`;

  beforeAll(() => {
    kv = new RedisKeyValueStore(url);
    dispatcher = new BullJobDispatcher(url);
  });
  afterAll(async () => {
    for (const name of ['hybrid-push', 'ldap-sync', 'maintenance'] as const)
      await dispatcher.queue(name).obliterate({ force: true });
    await dispatcher.close();
    await kv.close();
  });

  it('counters are atomic and the TTL is set exactly once', async () => {
    const key = `${prefix}:counter`;
    const results = await Promise.all(Array.from({ length: 50 }, () => kv.incr(key, 30)));
    expect([...results].sort((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    const ttl = await kv.ttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(30);
    await kv.incr(key, 999);
    expect(await kv.ttl(key)).toBeLessThanOrEqual(30); // later increments never extend the window
  });

  it('supports get / set with and without expiry, delete and ping', async () => {
    const a = `${prefix}:a`;
    expect(await kv.get(a)).toBeNull();
    expect(await kv.ttl(a)).toBe(-2);
    await kv.set(a, 'x');
    expect(await kv.get(a)).toBe('x');
    expect(await kv.ttl(a)).toBe(-1);
    await kv.set(a, 'y', 5);
    expect(await kv.ttl(a)).toBeGreaterThan(0);
    await kv.del(a, `${prefix}:missing`);
    expect(await kv.get(a)).toBeNull();
    expect(await kv.ping()).toBe(true);
  });

  it('parses the URL into BullMQ connection options with authentication', () => {
    expect(redisConnectionFromUrl(url)).toMatchObject({
      host: '127.0.0.1',
      password: 'test-redis-pw',
      maxRetriesPerRequest: null,
    });
  });

  it('registers the 08:00 Asia/Dili schedule idempotently and removes it again', async () => {
    const id = `${prefix}-alerts`;
    const queue = dispatcher.queue('maintenance');
    await dispatcher.schedule(
      id,
      'maintenance',
      { task: 'alerts' },
      { cron: '0 8 * * *', timezone: 'Asia/Dili' },
    );
    await dispatcher.schedule(
      id,
      'maintenance',
      { task: 'alerts' },
      { cron: '0 8 * * *', timezone: 'Asia/Dili' },
    );
    const mine = (await queue.getJobSchedulers()).filter((s) => s.key === id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ pattern: '0 8 * * *', tz: 'Asia/Dili', name: 'maintenance' });
    const next = getZonedParts(new Date(mine[0]!.next!), 'Asia/Dili');
    expect([next.hour, next.minute]).toEqual([8, 0]); // fires at 08:00 Dili time, i.e. 23:00 UTC the day before

    await dispatcher.schedule(id, 'maintenance', { task: 'alerts' }, { cron: '5 0 * * *' }); // replace in place
    expect(
      (await queue.getJobSchedulers()).filter((s) => s.key === id).map((s) => s.pattern),
    ).toEqual(['5 0 * * *']);
    await dispatcher.unschedule(id);
    expect((await queue.getJobSchedulers()).filter((s) => s.key === id)).toHaveLength(0);
  });

  it('delivers an enqueued job to a worker, and collapses duplicate job ids', async () => {
    let resolveJob!: (data: unknown) => void;
    const received = new Promise<unknown>((resolve) => (resolveJob = resolve));
    const worker = new Worker('hybrid-push', async (job) => resolveJob(job.data), {
      connection: redisConnectionFromUrl(url),
      prefix: '670pass',
    });
    try {
      await worker.waitUntilReady();
      await dispatcher.enqueue(
        'hybrid-push',
        { cardId: `${prefix}-card` },
        { jobId: `${prefix}-job` },
      );
      expect(await received).toEqual({ cardId: `${prefix}-card` });
    } finally {
      await worker.close();
    }

    const queue = dispatcher.queue('ldap-sync');
    await dispatcher.enqueue('ldap-sync', { n: 1 }, { jobId: `${prefix}-dup`, delayMs: 60_000 });
    await dispatcher.enqueue('ldap-sync', { n: 2 }, { jobId: `${prefix}-dup`, delayMs: 60_000 });
    expect(await queue.getDelayedCount()).toBe(1);
    const job = await queue.getJob(`${prefix}-dup`);
    expect(job?.opts.attempts).toBe(5);
    expect(job?.opts.backoff).toMatchObject({ type: 'exponential' });
  });
});

describe.skipIf(!env.TEST_MINIO_ENDPOINT)('MinIO: encrypted object storage (real server)', () => {
  const bucket = `t${randomBytes(4).toString('hex')}`;
  const options = () => ({
    endpoint: env.TEST_MINIO_ENDPOINT!,
    port: Number(env.TEST_MINIO_PORT),
    useSsl: false,
    accessKey: env.TEST_MINIO_ACCESS_KEY!,
    secretKey: env.TEST_MINIO_SECRET_KEY!,
    bucket,
  });

  it('creates the bucket on start-up and round-trips raw objects', async () => {
    const store = new MinioObjectStore(options());
    await store.init();
    await store.init(); // idempotent
    expect(await store.ping()).toBe(true);
    expect(await store.exists('a/b.bin')).toBe(false);
    expect(await store.get('a/b.bin')).toBeNull();
    await store.put('a/b.bin', Buffer.from('hello'));
    expect(await store.exists('a/b.bin')).toBe(true);
    expect((await store.get('a/b.bin'))?.toString()).toBe('hello');
    await store.put('a/big.bin', randomBytes(2 * 1024 * 1024));
    expect((await store.get('a/big.bin'))?.length).toBe(2 * 1024 * 1024);
    await store.delete('a/b.bin');
    expect(await store.exists('a/b.bin')).toBe(false);
  });

  it('keeps only ciphertext in MinIO and detects blobs moved to another key', async () => {
    const store = new MinioObjectStore(options());
    await store.init();
    const storage = new StorageService(store, { masterKey: Buffer.alloc(32, 9) } as never);
    const secret = Buffer.from('PORTRAIT-PIXELS-THAT-MUST-NOT-APPEAR-AT-REST');
    await storage.put('persons/p1/photo.jpg', secret);

    const atRest = (await store.get('persons/p1/photo.jpg'))!;
    expect(atRest.subarray(0, 5).toString()).toBe('670E1');
    expect(atRest.includes(secret)).toBe(false);
    expect((await storage.get('persons/p1/photo.jpg'))?.data).toEqual(secret);

    await store.put('persons/p2/photo.jpg', atRest); // an attacker with bucket access swaps objects
    await expect(storage.get('persons/p2/photo.jpg')).rejects.toThrow();
  });
});

describe.skipIf(!env.TEST_LDAP_HOST || !HAS_DB)('LDAP: real OpenLDAP directory', () => {
  const base = env.TEST_LDAP_BASE_DN ?? 'dc=example,dc=org';
  const peopleDn = `ou=people-${randomBytes(3).toString('hex')},${base}`;
  const runtime = () => ({
    host: env.TEST_LDAP_HOST!,
    port: Number(env.TEST_LDAP_PORT),
    useLdaps: false,
    verifyCertificate: true,
    baseDn: peopleDn,
    bindDn: env.TEST_LDAP_BIND_DN!,
    bindPassword: env.TEST_LDAP_BIND_PASSWORD!,
    userFilter: '(objectClass=inetOrgPerson)',
    attributes: [
      'entryUUID',
      'employeeNumber',
      'displayName',
      'title',
      'departmentNumber',
      'mail',
      'telephoneNumber',
    ],
  });
  const people = [1, 2, 3].map((n) => ({
    dn: `uid=user${n},${peopleDn}`,
    entry: {
      objectClass: ['inetOrgPerson', 'organizationalPerson', 'person', 'top'],
      uid: `user${n}`,
      cn: `User ${n}`,
      sn: `Surname${n}`,
      displayName: `Real Directory User ${n}`,
      employeeNumber: `RL-${n}`,
      title: 'Engineer',
      departmentNumber: 'Engineering',
      mail: `user${n}@example.org`,
      telephoneNumber: '+67077000000',
    },
  }));

  const admin = () => new Client({ url: `ldap://${env.TEST_LDAP_HOST}:${env.TEST_LDAP_PORT}` });

  beforeAll(async () => {
    const client = admin();
    await client.bind(env.TEST_LDAP_BIND_DN!, env.TEST_LDAP_BIND_PASSWORD!);
    await client.add(peopleDn, {
      objectClass: ['organizationalUnit', 'top'],
      ou: peopleDn.split(',')[0]!.slice(3),
    });
    for (const p of people) await client.add(p.dn, p.entry);
    await client.unbind();
  });
  afterAll(async () => {
    const client = admin();
    await client.bind(env.TEST_LDAP_BIND_DN!, env.TEST_LDAP_BIND_PASSWORD!);
    for (const p of people) await client.del(p.dn).catch(() => undefined);
    await client.del(peopleDn).catch(() => undefined);
    await client.unbind();
  });

  it('binds, searches and normalises entries', async () => {
    const directory = new LdaptsDirectory();
    expect(await directory.test(runtime())).toEqual({ sampleCount: 3 });
    const seen: Array<Record<string, string | string[]>> = [];
    const count = await directory.fetchUsers(runtime(), (e) => void seen.push(e));
    expect(count).toBe(3);
    const first = seen.find((e) => e.employeeNumber === 'RL-1')!;
    expect(first).toMatchObject({
      displayName: 'Real Directory User 1',
      departmentNumber: 'Engineering',
      mail: 'user1@example.org',
    });
    expect(String(first.entryUUID)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('rejects wrong credentials and an unreachable server cleanly', async () => {
    const directory = new LdaptsDirectory();
    await expect(directory.test({ ...runtime(), bindPassword: 'wrong' })).rejects.toThrow();
    await expect(directory.test({ ...runtime(), port: 1 })).rejects.toThrow();
  });

  it('end to end: an admin saves the connector and a sync creates people from the live directory', async () => {
    const ctx = await createTestApp(
      { UNLICENSED_PROFILE_CAP: '1000' },
      { configure: (b) => b.overrideProvider(LDAP_DIRECTORY).useValue(new LdaptsDirectory()) },
    );
    try {
      const w = await createWorld(ctx);
      const save = await http(ctx)
        .put(`${API}/integrations/ldap`)
        .set(bearer(w.tokens.admin))
        .send({
          host: env.TEST_LDAP_HOST,
          port: Number(env.TEST_LDAP_PORT),
          useLdaps: false,
          baseDn: peopleDn,
          bindDn: env.TEST_LDAP_BIND_DN,
          bindPassword: env.TEST_LDAP_BIND_PASSWORD,
          userFilter: '(objectClass=inetOrgPerson)',
          attributeMapping: {
            externalId: 'entryUUID',
            employeeOrMemberNo: 'employeeNumber',
            fullName: 'displayName',
            titleOrRank: 'title',
            department: 'departmentNumber',
            email: 'mail',
            phone: 'telephoneNumber',
          },
          enabled: true,
        });
      expect(save.status).toBe(200);
      expect(
        (await http(ctx).post(`${API}/integrations/ldap/test`).set(bearer(w.tokens.admin)).send({}))
          .body,
      ).toEqual({ ok: true, sampleCount: 3 });

      const dry = await http(ctx)
        .post(`${API}/integrations/ldap/sync`)
        .set(bearer(w.tokens.admin))
        .send({});
      expect(dry.body).toMatchObject({ dryRun: true, fetched: 3, created: 3, failed: 0 });
      const real = await http(ctx)
        .post(`${API}/integrations/ldap/sync`)
        .set(bearer(w.tokens.admin))
        .send({ dryRun: false });
      expect(real.body).toMatchObject({ dryRun: false, created: 3, failed: 0 });

      const person = await ctx.prisma.person.findUniqueOrThrow({
        where: { employeeOrMemberNo: 'RL-2' },
        include: { department: true },
      });
      expect(person).toMatchObject({
        fullName: 'Real Directory User 2',
        syncSource: 'LDAP',
        email: 'user2@example.org',
      });
      expect(person.externalId).toMatch(/^[0-9a-f-]{36}$/);
      expect(person.department.name).toBe('Engineering'); // created from the directory value
      expect(
        (
          await http(ctx)
            .post(`${API}/integrations/ldap/sync`)
            .set(bearer(w.tokens.admin))
            .send({ dryRun: false })
        ).body,
      ).toMatchObject({ created: 0, unchanged: 3 });
    } finally {
      await ctx.close();
    }
  });
});
