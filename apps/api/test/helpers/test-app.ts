import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { generateKeyPair } from '@670pass/license-keygen';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { KV_STORE } from '../../src/common/kv/kv-store.js';
import { MemoryKeyValueStore } from '../../src/common/kv/memory-kv.js';
import { APP_CONFIG, loadConfig, type AppConfig } from '../../src/config/env.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';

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

export async function createTestApp(overrides: Record<string, string> = {}): Promise<TestContext> {
  const vendor = { keyId: 'test-v1', ...generateKeyPair() };
  const dir = mkdtempSync(join(tmpdir(), 'pass670-'));
  const machineId = randomBytes(16).toString('hex');
  const machineIdPath = join(dir, 'machine-id');
  writeFileSync(machineIdPath, `${machineId}\n`);

  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgresql://unused',
    MASTER_KEY: randomBytes(32).toString('base64'),
    JWT_ACCESS_SECRET: randomBytes(48).toString('base64url'),
    COOKIE_SECURE: 'false',
    LOCKOUT_MAX_ATTEMPTS: '3',
    LOCKOUT_MINUTES: '15',
    MACHINE_ID_PATH: machineIdPath,
    LICENSE_FINGERPRINT_SALT: 'test-salt',
    LICENSE_PUBLIC_KEYS: JSON.stringify({ [vendor.keyId]: vendor.publicKeyPem }),
    UNLICENSED_PROFILE_CAP: '2',
    ...overrides,
  });

  const kv = new MemoryKeyValueStore();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(config)
    .overrideProvider(KV_STORE)
    .useValue(kv)
    .compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app, config);
  await app.init();

  return {
    app,
    prisma: app.get(PrismaService),
    config,
    kv,
    vendor,
    machineId,
    close: () => app.close(),
  };
}
