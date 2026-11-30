/* eslint-disable no-console -- command-line tool: its output is the interface */
/**
 * Break-glass account recovery for operators with shell access to the server:
 *
 *   docker compose run --rm --no-deps migrate node dist/seed/recover-admin.js <username> [--reset-mfa]
 *
 * Sets a new random password (printed once), forces a password change at the next sign-in, re-activates
 * the account, ends its sessions, clears its login lock-out and — with --reset-mfa — removes the second
 * factor (lost phone). The action is written to the tamper-evident audit log as `system:recovery`.
 * Set RECOVER_PASSWORD to choose the password instead of generating one.
 */
import { hash } from '@node-rs/argon2';
import { Redis } from 'ioredis';
import { passwordSchema } from '@670pass/shared';
import { AuditChainWriter } from '../audit/audit-writer.js';
import { ARGON2_PARAMS } from '../common/crypto/argon2-params.js';
import { loadConfig } from '../config/env.js';
import { createPrismaClient } from '../prisma/prisma.service.js';
import { generatePassword } from './seed.js';

const args = process.argv.slice(2);
const username = args.find((a) => !a.startsWith('--'));
const resetMfa = args.includes('--reset-mfa');
if (!username) {
  console.error('Usage: node dist/seed/recover-admin.js <username> [--reset-mfa]');
  process.exit(2);
}

const config = loadConfig();
const client = createPrismaClient(config.databaseUrl);
const redis = new Redis(config.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1 });

try {
  const user = await client.user.findFirst({
    where: { username: { equals: username, mode: 'insensitive' } },
    select: { id: true, username: true, email: true, isActive: true, mfaEnabled: true },
  });
  if (!user) {
    console.error(`No user named "${username}".`);
    process.exit(1);
  }

  const chosen = process.env.RECOVER_PASSWORD?.trim();
  if (chosen && !passwordSchema.safeParse(chosen).success) {
    console.error(
      'RECOVER_PASSWORD does not meet the password policy (12+ chars, upper, lower, digit, symbol).',
    );
    process.exit(1);
  }
  const password = chosen || generatePassword();
  const passwordHash = await hash(password, ARGON2_PARAMS);
  const audit = new AuditChainWriter();

  await client.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        passwordChangedAt: new Date(),
        mustChangePassword: true,
        isActive: true,
        ...(resetMfa ? { mfaEnabled: false, mfaSecretEncrypted: null } : {}),
      },
    });
    await tx.refreshSession.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await audit.append(tx, {
      action: 'USER_UPDATED',
      entityType: 'User',
      entityId: user.id,
      actor: { userId: null, username: 'system:recovery' },
      before: { isActive: user.isActive, mfaEnabled: user.mfaEnabled },
      after: { passwordReset: true, isActive: true, mfaReset: resetMfa },
    });
  });

  // Clear a lock-out that may be in force for this login (counters are per normalised identifier).
  try {
    await redis.connect();
    const identifiers = [user.username.toLowerCase(), user.email.toLowerCase()];
    await redis.del(
      ...identifiers.flatMap((id) => [`login:fail:user:${id}`, `login:lock:user:${id}`]),
    );
  } catch {
    console.warn('Could not reach Redis to clear the lock-out; it expires on its own.');
  }

  const bar = '='.repeat(64);
  console.log(
    `\n${bar}\n  Account "${user.username}" recovered${resetMfa ? ' (second factor removed)' : ''}.\n` +
      `  New password (shown once): ${password}\n  It must be changed at the next sign-in.\n${bar}\n`,
  );
} finally {
  redis.disconnect();
  await client.$disconnect();
}
