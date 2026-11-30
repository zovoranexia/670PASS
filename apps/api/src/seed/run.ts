/* eslint-disable no-console -- command-line tool: its output is the interface */
/**
 * CLI entry. Development: `pnpm --filter @670pass/api db:seed`; production image: `node dist/seed/run.js`.
 * Idempotent — safe to run after every migration.
 */
import { loadConfig } from '../config/env.js';
import { createPrismaClient } from '../prisma/prisma.service.js';
import { runSeed } from './seed.js';

try {
  process.loadEnvFile('.env');
} catch {
  /* rely on the real environment */
}

const config = loadConfig();
const client = createPrismaClient(config.databaseUrl);

try {
  const result = await runSeed(client, {
    masterKey: config.masterKey,
    orgName: process.env.SEED_ORG_NAME,
    orgShortName: process.env.SEED_ORG_SHORT_NAME,
    idPrefix: process.env.SEED_ID_PREFIX,
    adminUsername: process.env.SEED_ADMIN_USERNAME,
    adminEmail: process.env.SEED_ADMIN_EMAIL,
    adminPassword: process.env.SEED_ADMIN_PASSWORD || undefined,
    log: (message) => console.log(`[seed] ${message}`),
  });

  if (result.generatedAdminPassword) {
    const bar = '='.repeat(64);
    console.log(
      `\n${bar}\n  INITIAL SUPER ADMIN PASSWORD (shown once — store it safely)\n\n    ${result.generatedAdminPassword}\n\n  You must change it at first sign-in.\n${bar}\n`,
    );
  }
  console.log('[seed] done');
} finally {
  await client.$disconnect();
}
