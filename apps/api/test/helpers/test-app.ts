import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { generateKeyPair } from '@670pass/license-keygen';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { KV_STORE } from '../../src/common/kv/kv-store.js';
import { MemoryKeyValueStore } from '../../src/common/kv/memory-kv.js';
import { APP_CONFIG, loadConfig, type AppConfig } from '../../src/config/env.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { createIsolatedDatabase, type IsolatedDatabase } from './isolated-db.js';

export const HAS_DB = Boolean(process.env.TEST_DATABASE_URL);

export interface TestContext {
  app: NestExpressApplication;
  prisma: PrismaService;
  config: AppConfig;
  kv: MemoryKeyValueStore;
  /** Vendor key pair used to sign test licences */
  vendor: { keyId: string; privateKeyPem: string; publicKeyPem: string };
  machineId: string;
  close(): Promise<void>;
}

/**
 * Every app gets its OWN freshly migrated database unless a DATABASE_URL override is supplied, so
 * suites can change settings, licences and templates without affecting each other.
 */
export async function createTestApp(
  overrides: Record<string, string> = {},
  options: { configure?: (builder: TestingModuleBuilder) => TestingModuleBuilder } = {},
): Promise<TestContext> {
  const isolated: IsolatedDatabase | null =
    HAS_DB && !overrides.DATABASE_URL ? await createIsolatedDatabase() : null;
  const vendor = { keyId: 'test-v1', ...generateKeyPair() };
  const dir = mkdtempSync(join(tmpdir(), 'pass670-'));
  const machineId = randomBytes(16).toString('hex');
  const machineIdPath = join(dir, 'machine-id');
  writeFileSync(machineIdPath, `${machineId}\n`);

  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgresql://unused',
    // Fixed on purpose: integration suites share one database, and keys/secrets seeded by one suite
    // (e.g. the QR signing key) must stay decryptable by the next.
    MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
    JWT_ACCESS_SECRET: randomBytes(48).toString('base64url'),
    COOKIE_SECURE: 'false',
    LOCKOUT_MAX_ATTEMPTS: '3',
    LOCKOUT_MINUTES: '15',
    MACHINE_ID_PATH: machineIdPath,
    LICENSE_FINGERPRINT_SALT: 'test-salt',
    LICENSE_PUBLIC_KEYS: JSON.stringify({ [vendor.keyId]: vendor.publicKeyPem }),
    UNLICENSED_PROFILE_CAP: '2',
    STORAGE_DRIVER: 'memory',
    JOBS_ENABLED: 'false',
    ...overrides,
    ...(isolated ? { DATABASE_URL: isolated.url } : {}),
  });

  const kv = new MemoryKeyValueStore();
  const builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(config)
    .overrideProvider(KV_STORE)
    .useValue(kv);
  const moduleRef = await (options.configure ? options.configure(builder) : builder).compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true });
  configureApp(app, config);
  await app.init();

  return {
    app,
    prisma: app.get(PrismaService),
    config,
    kv,
    vendor,
    machineId,
    close: async () => {
      await app.close();
      await isolated?.drop();
    },
  };
}
