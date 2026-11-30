import { Inject, Injectable } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { APP_CONFIG, type AppConfig } from '../config/env.js';

export const ASSET_FILES = ['front.png', 'back.png', 'uv.png'] as const;
export type AssetFile = (typeof ASSET_FILES)[number];

export function isAssetFile(value: string): value is AssetFile {
  return (ASSET_FILES as readonly string[]).includes(value);
}

/** Storage key of a rendered print asset. */
export const assetKey = (jobId: string, file: AssetFile) => `print/${jobId}/${file}`;

/**
 * Short-lived, tamper-proof download links for print assets. The agent authenticates over its
 * WebSocket; the (encrypted-at-rest) card images are then fetched over HTTPS with a link that only
 * works for one job, one file and a few minutes.
 */
@Injectable()
export class AssetSigner {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  private mac(jobId: string, file: AssetFile, exp: number): Buffer {
    return createHmac('sha256', this.config.masterKey)
      .update(`670pass/print-asset/v1\n${jobId}\n${file}\n${exp}`)
      .digest();
  }

  /** Absolute URL an agent can GET, valid for `printAssetTtlSeconds`. */
  url(jobId: string, file: AssetFile, now: Date = new Date()): { url: string; expiresAt: Date } {
    const expiresAt = new Date(now.getTime() + this.config.printAssetTtlSeconds * 1000);
    const exp = Math.floor(expiresAt.getTime() / 1000);
    const sig = this.mac(jobId, file, exp).toString('base64url');
    return {
      url: `${this.config.publicBaseUrl}/api/v1/print/assets/${jobId}/${file}?exp=${exp}&sig=${sig}`,
      expiresAt,
    };
  }

  verify(
    jobId: string,
    file: AssetFile,
    exp: number,
    sig: string,
    now: Date = new Date(),
  ): boolean {
    if (!Number.isInteger(exp) || exp * 1000 < now.getTime()) return false;
    let given: Buffer;
    try {
      given = Buffer.from(sig, 'base64url');
    } catch {
      return false;
    }
    const expected = this.mac(jobId, file, exp);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }
}
