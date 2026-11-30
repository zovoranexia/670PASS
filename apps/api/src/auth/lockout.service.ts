import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AppException } from '../common/errors/app-exception.js';
import { KV_STORE, type KeyValueStore } from '../common/kv/kv-store.js';
import { APP_CONFIG, type AppConfig } from '../config/env.js';

/** Per-IP failure budget is a multiple of the per-account one (shared NAT / kiosk PCs). */
const IP_BUDGET_MULTIPLIER = 6;

/**
 * Brute-force protection in Redis. Failures are counted per normalised login identifier —
 * whether or not the account exists, so lock behaviour cannot be used to enumerate users — and per
 * client IP. Reaching the budget locks the key for LOCKOUT_MINUTES.
 */
@Injectable()
export class LockoutService {
  constructor(
    @Inject(KV_STORE) private readonly kv: KeyValueStore,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private get windowSeconds(): number {
    return this.config.lockoutMinutes * 60;
  }

  private keys(identifier: string, ip: string | null) {
    return {
      userFails: `login:fail:user:${identifier}`,
      userLock: `login:lock:user:${identifier}`,
      ipFails: ip ? `login:fail:ip:${ip}` : null,
      ipLock: ip ? `login:lock:ip:${ip}` : null,
    };
  }

  private tooManyAttempts(seconds: number): AppException {
    return new AppException(HttpStatus.TOO_MANY_REQUESTS, 'ACCOUNT_LOCKED', 'auth.accountLocked', {
      minutes: Math.max(1, Math.ceil(seconds / 60)),
    });
  }

  /** Throws 429 ACCOUNT_LOCKED while a lock is active. */
  async assertNotLocked(identifier: string, ip: string | null): Promise<void> {
    const k = this.keys(identifier, ip);
    for (const lockKey of [k.userLock, k.ipLock]) {
      if (!lockKey) continue;
      const remaining = await this.kv.ttl(lockKey);
      if (remaining > 0) throw this.tooManyAttempts(remaining);
    }
  }

  /** Counts a failed attempt; returns the lock exception when this failure exhausted the budget. */
  async recordFailure(identifier: string, ip: string | null): Promise<AppException | null> {
    const k = this.keys(identifier, ip);
    const userFails = await this.kv.incr(k.userFails, this.windowSeconds);
    let lockedFor = 0;
    if (userFails >= this.config.lockoutMaxAttempts) {
      await this.kv.set(k.userLock, '1', this.windowSeconds);
      lockedFor = this.windowSeconds;
    }
    if (k.ipFails && k.ipLock) {
      const ipFails = await this.kv.incr(k.ipFails, this.windowSeconds);
      if (ipFails >= this.config.lockoutMaxAttempts * IP_BUDGET_MULTIPLIER) {
        await this.kv.set(k.ipLock, '1', this.windowSeconds);
        lockedFor = this.windowSeconds;
      }
    }
    return lockedFor > 0 ? this.tooManyAttempts(lockedFor) : null;
  }

  /** Clears the account counters after a successful sign-in (the IP counter keeps decaying). */
  async reset(identifier: string): Promise<void> {
    const k = this.keys(identifier, null);
    await this.kv.del(k.userFails, k.userLock);
  }
}
