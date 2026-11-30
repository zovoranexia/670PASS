import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as OTPAuth from 'otpauth';
import { describe, expect, it } from 'vitest';
import { AppException } from '../common/errors/app-exception.js';
import { MemoryKeyValueStore } from '../common/kv/memory-kv.js';
import type { AppConfig } from '../config/env.js';
import { PERMISSIONS_KEY, RequirePermissions } from './decorators.js';
import { PermissionsGuard } from './guards.js';
import { LockoutService } from './lockout.service.js';
import { PasswordService } from './password.service.js';
import { TotpService } from './totp.service.js';

describe('PasswordService (Argon2id)', () => {
  const service = new PasswordService();

  it('hashes with Argon2id, verifies, and rejects wrong passwords / garbage hashes', async () => {
    const hash = await service.hash('Correct-Horse-9!');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await service.verify(hash, 'Correct-Horse-9!')).toBe(true);
    expect(await service.verify(hash, 'wrong')).toBe(false);
    expect(await service.verify('not-a-hash', 'x')).toBe(false);
    expect(await service.hash('Correct-Horse-9!')).not.toBe(hash); // unique salt
    await expect(service.verifyDummy('anything')).resolves.toBeUndefined();
  });

  it('flags weaker or non-Argon2id hashes for transparent upgrade', async () => {
    expect(service.needsRehash(await service.hash('x'))).toBe(false);
    expect(service.needsRehash('$argon2id$v=19$m=4096,t=1,p=1$c2FsdHNhbHQ$aGFzaA')).toBe(true);
    expect(
      service.needsRehash('$2b$10$abcdefghijklmnopqrstuuAbCdEfGhIjKlMnOpQrStUvWxYz012345'),
    ).toBe(true);
  });
});

describe('LockoutService (brute-force protection)', () => {
  const config = { lockoutMaxAttempts: 3, lockoutMinutes: 15 } as AppConfig;
  const make = () => {
    let now = 1_000_000;
    const kv = new MemoryKeyValueStore(() => now);
    return { service: new LockoutService(kv, config), advance: (s: number) => (now += s * 1000) };
  };

  it('locks after the configured number of failures and reports remaining minutes', async () => {
    const { service } = make();
    await service.assertNotLocked('alice', '1.1.1.1');
    expect(await service.recordFailure('alice', '1.1.1.1')).toBeNull();
    expect(await service.recordFailure('alice', '1.1.1.1')).toBeNull();
    const locked = await service.recordFailure('alice', '1.1.1.1');
    expect(locked).toBeInstanceOf(AppException);
    expect(locked?.getStatus()).toBe(429);
    expect(locked?.params).toEqual({ minutes: 15 });
    await expect(service.assertNotLocked('alice', '9.9.9.9')).rejects.toMatchObject({
      code: 'ACCOUNT_LOCKED',
    });
    await service.assertNotLocked('bob', '9.9.9.9'); // other accounts unaffected
  });

  it('counts unknown identifiers too (no user enumeration) and unlocks after the window', async () => {
    const { service, advance } = make();
    for (let i = 0; i < 3; i++) await service.recordFailure('ghost', null);
    await expect(service.assertNotLocked('ghost', null)).rejects.toMatchObject({
      code: 'ACCOUNT_LOCKED',
    });
    advance(15 * 60 + 1);
    await service.assertNotLocked('ghost', null);
  });

  it('a successful login resets the account counter', async () => {
    const { service } = make();
    await service.recordFailure('carol', null);
    await service.recordFailure('carol', null);
    await service.reset('carol');
    expect(await service.recordFailure('carol', null)).toBeNull();
    expect(await service.recordFailure('carol', null)).toBeNull();
  });

  it('locks a whole IP after a much larger failure budget (spraying many accounts)', async () => {
    const { service } = make();
    let locked = null;
    for (let i = 0; i < 18 && !locked; i++)
      locked = await service.recordFailure(`user${i}`, '6.6.6.6');
    expect(locked).not.toBeNull();
    await expect(service.assertNotLocked('someone-else', '6.6.6.6')).rejects.toMatchObject({
      code: 'ACCOUNT_LOCKED',
    });
  });
});

describe('TotpService', () => {
  const kv = new MemoryKeyValueStore();
  const service = new TotpService(kv);
  const secret = service.generateSecret();
  const gen = (offsetSteps = 0) =>
    new OTPAuth.TOTP({
      secret: OTPAuth.Secret.fromBase32(secret),
      digits: 6,
      period: 30,
      algorithm: 'SHA1',
    }).generate({
      timestamp: Date.now() + offsetSteps * 30_000,
    });

  it('builds an otpauth URI and a 32-char base32 secret', () => {
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    const uri = service.uri(secret, 'alice');
    expect(uri).toMatch(/^otpauth:\/\/totp\/670PASS:alice\?/);
    expect(uri).toContain(`secret=${secret}`);
  });

  it('accepts a valid code once, then rejects its replay', async () => {
    const code = gen();
    expect(await service.verify('u1', secret, code)).toBe(true);
    expect(await service.verify('u1', secret, code)).toBe(false);
    expect(await service.verify('u2', secret, gen(1))).toBe(true); // another user, next step (clock drift window)
  });

  it('rejects malformed, stale and wrong codes', async () => {
    expect(await service.verify('u3', secret, '12345')).toBe(false);
    expect(await service.verify('u3', secret, 'abcdef')).toBe(false);
    expect(await service.verify('u3', secret, gen(-5))).toBe(false); // 2.5 minutes old
    expect(await service.verify('u3', secret, '000000')).toBe(false);
  });
});

describe('PermissionsGuard', () => {
  class Handlers {
    @RequirePermissions('card:approve', 'card:read')
    approve() {}
    open() {}
  }
  const guard = new PermissionsGuard(new Reflector());
  const ctx = (handler: () => void, user?: { permissions: Set<string> }) =>
    ({
      getHandler: () => handler,
      getClass: () => Handlers,
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    }) as unknown as ExecutionContext;

  it('stores metadata, allows holders of ALL permissions, forbids partial holders', () => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, Handlers.prototype.approve)).toEqual([
      'card:approve',
      'card:read',
    ]);
    expect(
      guard.canActivate(
        ctx(Handlers.prototype.approve, {
          permissions: new Set(['card:approve', 'card:read', 'x']),
        }),
      ),
    ).toBe(true);
    expect(() =>
      guard.canActivate(
        ctx(Handlers.prototype.approve, { permissions: new Set(['card:approve']) }),
      ),
    ).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
  });

  it('401 without a user, and routes without requirements pass', () => {
    expect(() => guard.canActivate(ctx(Handlers.prototype.approve))).toThrow(
      expect.objectContaining({ code: 'UNAUTHORIZED' }),
    );
    expect(guard.canActivate(ctx(Handlers.prototype.open, { permissions: new Set() }))).toBe(true);
  });
});
