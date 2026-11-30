import { Inject, Injectable } from '@nestjs/common';
import * as OTPAuth from 'otpauth';
import { KV_STORE, type KeyValueStore } from '../common/kv/kv-store.js';

const PERIOD_SECONDS = 30;
const ISSUER = '670PASS';

@Injectable()
export class TotpService {
  constructor(@Inject(KV_STORE) private readonly kv: KeyValueStore) {}

  generateSecret(): string {
    return new OTPAuth.Secret({ size: 20 }).base32;
  }

  private totp(secretBase32: string, label = 'user'): OTPAuth.TOTP {
    return new OTPAuth.TOTP({
      issuer: ISSUER,
      label,
      algorithm: 'SHA1', // the only algorithm every authenticator app supports
      digits: 6,
      period: PERIOD_SECONDS,
      secret: OTPAuth.Secret.fromBase32(secretBase32),
    });
  }

  /** otpauth:// URI the web UI renders as a QR code. */
  uri(secretBase32: string, username: string): string {
    return this.totp(secretBase32, username).toString();
  }

  /**
   * Accepts the current step ±1 (clock drift) and rejects a code that was already used, so a
   * shoulder-surfed code cannot be replayed within its validity window.
   */
  async verify(
    userId: string,
    secretBase32: string,
    code: string,
    nowMs = Date.now(),
  ): Promise<boolean> {
    if (!/^\d{6}$/.test(code)) return false;
    const delta = this.totp(secretBase32).validate({ token: code, window: 1, timestamp: nowMs });
    if (delta === null) return false;
    const step = Math.floor(nowMs / 1000 / PERIOD_SECONDS) + delta;
    const uses = await this.kv.incr(`totp:used:${userId}:${step}`, PERIOD_SECONDS * 4);
    return uses === 1;
  }
}
