import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './env.js';

const valid = () => ({
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  MASTER_KEY: randomBytes(32).toString('base64'),
  JWT_ACCESS_SECRET: randomBytes(32).toString('base64'),
});

describe('loadConfig', () => {
  it('applies safe defaults', () => {
    const c = loadConfig(valid());
    expect(c).toMatchObject({
      nodeEnv: 'development',
      port: 4000,
      jwtAccessTtlSeconds: 900,
      refreshTtlDays: 7,
      lockoutMaxAttempts: 5,
      lockoutMinutes: 15,
      cookieSecure: false,
      machineIdPath: '/etc/machine-id',
    });
    expect(c.masterKey).toHaveLength(32);
    expect(c.corsOrigins).toEqual(['http://localhost:3000']);
  });

  it('fails fast with every problem listed', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL[\s\S]*MASTER_KEY[\s\S]*JWT_ACCESS_SECRET/);
    expect(() =>
      loadConfig({ ...valid(), MASTER_KEY: Buffer.alloc(16).toString('base64') }),
    ).toThrow(/32 random bytes/);
    expect(() => loadConfig({ ...valid(), JWT_ACCESS_SECRET: 'short' })).toThrow(/at least 32/);
    expect(() => loadConfig({ ...valid(), JWT_ACCESS_TTL_SECONDS: '999999' })).toThrow();
  });

  it('forces secure cookies in production', () => {
    expect(loadConfig({ ...valid(), NODE_ENV: 'production' }).cookieSecure).toBe(true);
    expect(() =>
      loadConfig({ ...valid(), NODE_ENV: 'production', COOKIE_SECURE: 'false' }),
    ).toThrow(/COOKIE_SECURE/);
  });

  it('parses licence public keys and rejects malformed ones', () => {
    const pem = '-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----\n';
    expect(
      loadConfig({ ...valid(), LICENSE_PUBLIC_KEYS: JSON.stringify({ v1: pem }) })
        .licensePublicKeys,
    ).toEqual({ v1: pem });
    expect(() =>
      loadConfig({ ...valid(), LICENSE_PUBLIC_KEYS: JSON.stringify({ v1: 'nope' }) }),
    ).toThrow(/keyId -> PEM/);
  });
});
