import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import pg from 'pg';

/**
 * Integration tests run only when TEST_ADMIN_DATABASE_URL points at a disposable PostgreSQL
 * server (a role allowed to CREATE DATABASE). We create a fresh database, apply the real
 * migrations (including the audit-immutability triggers), and drop it afterwards — nothing
 * else on that server is touched.
 *
 *   TEST_ADMIN_DATABASE_URL=postgresql://user:pass@127.0.0.1:5432/postgres pnpm test
 */
export default async function setup(): Promise<(() => Promise<void>) | undefined> {
  const adminUrl = process.env.TEST_ADMIN_DATABASE_URL;
  if (!adminUrl) {
    console.warn(
      '[tests] TEST_ADMIN_DATABASE_URL not set — database integration tests will be skipped',
    );
    return undefined;
  }

  const dbName = `pass670_test_${randomBytes(5).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${dbName}"`);
  await admin.end();

  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  process.env.TEST_DATABASE_URL = url.toString();
  process.env.TEST_DATABASE_ADMIN_URL = url.toString(); // same DB, owner connection (used to prove tamper detection)

  execSync('pnpm exec prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: url.toString() },
    stdio: 'pipe',
  });

  return async () => {
    const cleanup = new pg.Client({ connectionString: adminUrl });
    await cleanup.connect();
    await cleanup.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await cleanup.end();
  };
}
