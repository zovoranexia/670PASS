import { readFileSync } from 'node:fs';
import { z } from 'zod';

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

const masterKeySchema = z
  .string({ message: 'MASTER_KEY is required' })
  .refine((v) => Buffer.from(v, 'base64').length === 32, {
    message: 'MASTER_KEY must be 32 random bytes encoded as base64',
  });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CORS_ORIGINS: z.string().default('http://localhost:3000'),
  TRUST_PROXY: bool.default(false),

  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://localhost:6379'),

  MASTER_KEY: masterKeySchema,
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  COOKIE_SECURE: bool.optional(),
  LOCKOUT_MAX_ATTEMPTS: z.coerce.number().int().min(3).max(20).default(5),
  LOCKOUT_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),

  MACHINE_ID_PATH: z.string().default('/etc/machine-id'),
  LICENSE_FINGERPRINT_SALT: z.string().default(''),
  LICENSE_PUBLIC_KEYS: z.string().optional(),
  LICENSE_PUBLIC_KEYS_FILE: z.string().optional(),
  UNLICENSED_PROFILE_CAP: z.coerce.number().int().min(0).default(25),

  /**
   * `fs`: encrypted files in STORAGE_PATH (the default of the Docker deployment);
   * `minio`: any S3-compatible server; `memory`: tests / throw-away development only
   */
  STORAGE_DRIVER: z.enum(['minio', 'fs', 'memory']).default('minio'),
  STORAGE_PATH: z.string().min(1).default('/var/lib/670pass/objects'),
  MINIO_ENDPOINT: z.string().default('localhost'),
  MINIO_PORT: z.coerce.number().int().min(1).max(65535).default(9000),
  MINIO_USE_SSL: bool.default(false),
  MINIO_ACCESS_KEY: z.string().default(''),
  MINIO_SECRET_KEY: z.string().default(''),
  MINIO_BUCKET: z.string().min(3).max(63).default('670pass'),

  /** BullMQ workers + schedulers. Disabled in tests and when Redis is unavailable. */
  JOBS_ENABLED: bool.default(true),
  /** e.g. smtps://user:pass@smtp.example.org:465 — unset disables e-mail digests */
  SMTP_URL: z.string().optional(),
  SMTP_FROM: z.string().default('670PASS <no-reply@670pass.local>'),
  /** Written by deploy/scripts/backup.sh, read by the dashboard Backup Health widget */
  BACKUP_STATUS_FILE: z.string().default('/var/backups/670pass/status.json'),

  /** Base URL print agents use to download render assets (the API's address as seen from the print PC) */
  PUBLIC_BASE_URL: z.url().optional(),
  /** Lifetime of the signed asset URLs handed to a print agent */
  PRINT_ASSET_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(600),
  /** Automatic retries of a failed print job (retryable failures only) */
  PRINT_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(2),
  /** Base delay before a failed job is re-sent (multiplied by the attempt number) */
  PRINT_RETRY_DELAY_MS: z.coerce.number().int().min(0).max(300_000).default(5000),
});

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  corsOrigins: string[];
  trustProxy: boolean;
  databaseUrl: string;
  redisUrl: string;
  masterKey: Buffer;
  jwtAccessSecret: string;
  jwtAccessTtlSeconds: number;
  refreshTtlDays: number;
  cookieSecure: boolean;
  lockoutMaxAttempts: number;
  lockoutMinutes: number;
  machineIdPath: string;
  licenseFingerprintSalt: string;
  /** keyId -> PEM public key */
  licensePublicKeys: Record<string, string>;
  unlicensedProfileCap: number;
  storage: {
    driver: 'minio' | 'fs' | 'memory';
    /** Root directory of the `fs` driver */
    path: string;
    endpoint: string;
    port: number;
    useSsl: boolean;
    accessKey: string;
    secretKey: string;
    bucket: string;
  };
  jobsEnabled: boolean;
  smtpUrl: string | null;
  smtpFrom: string;
  backupStatusFile: string;
  publicBaseUrl: string;
  printAssetTtlSeconds: number;
  printMaxRetries: number;
  printRetryDelayMs: number;
}

export const APP_CONFIG = Symbol('APP_CONFIG');

function parsePublicKeys(
  raw: string | undefined,
  file: string | undefined,
): Record<string, string> {
  const text = raw?.trim() || (file ? readFileSync(file, 'utf8') : '');
  if (!text) return {};
  const parsed = z
    .record(z.string(), z.string().includes('BEGIN PUBLIC KEY'))
    .safeParse(JSON.parse(text));
  if (!parsed.success) {
    throw new Error('LICENSE_PUBLIC_KEYS must be a JSON map of keyId -> PEM public key');
  }
  return parsed.data;
}

/** Validates the environment once at start-up and fails fast with a readable message. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const lines = result.error.issues.map(
      (i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`,
    );
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
  }
  const e = result.data;
  const cookieSecure = e.COOKIE_SECURE ?? e.NODE_ENV === 'production';
  if (e.NODE_ENV === 'production' && !cookieSecure) {
    throw new Error(
      'Invalid environment configuration:\n  - COOKIE_SECURE must be true in production',
    );
  }
  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    corsOrigins: e.CORS_ORIGINS.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    trustProxy: e.TRUST_PROXY,
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    masterKey: Buffer.from(e.MASTER_KEY, 'base64'),
    jwtAccessSecret: e.JWT_ACCESS_SECRET,
    jwtAccessTtlSeconds: e.JWT_ACCESS_TTL_SECONDS,
    refreshTtlDays: e.REFRESH_TTL_DAYS,
    cookieSecure,
    lockoutMaxAttempts: e.LOCKOUT_MAX_ATTEMPTS,
    lockoutMinutes: e.LOCKOUT_MINUTES,
    machineIdPath: e.MACHINE_ID_PATH,
    licenseFingerprintSalt: e.LICENSE_FINGERPRINT_SALT,
    licensePublicKeys: parsePublicKeys(e.LICENSE_PUBLIC_KEYS, e.LICENSE_PUBLIC_KEYS_FILE),
    unlicensedProfileCap: e.UNLICENSED_PROFILE_CAP,
    storage: {
      driver: e.STORAGE_DRIVER,
      path: e.STORAGE_PATH,
      endpoint: e.MINIO_ENDPOINT,
      port: e.MINIO_PORT,
      useSsl: e.MINIO_USE_SSL,
      accessKey: e.MINIO_ACCESS_KEY,
      secretKey: e.MINIO_SECRET_KEY,
      bucket: e.MINIO_BUCKET,
    },
    jobsEnabled: e.JOBS_ENABLED,
    smtpUrl: e.SMTP_URL?.trim() || null,
    smtpFrom: e.SMTP_FROM,
    backupStatusFile: e.BACKUP_STATUS_FILE,
    publicBaseUrl: (e.PUBLIC_BASE_URL ?? `http://localhost:${e.PORT}`).replace(/\/+$/, ''),
    printAssetTtlSeconds: e.PRINT_ASSET_TTL_SECONDS,
    printMaxRetries: e.PRINT_MAX_RETRIES,
    printRetryDelayMs: e.PRINT_RETRY_DELAY_MS,
  };
}
