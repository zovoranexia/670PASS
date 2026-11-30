import {
  LICENSE_SIGNING_DOMAIN,
  base64UrlDecode,
  canonicalizeLicensePayload,
  licenseFileSchema,
  utf8Encode,
  type LicensePayload,
  type LicenseStatus,
} from '@670pass/shared';
import { ed25519Verify } from '../common/crypto/ed25519.js';

export type LicenseFailure = 'MALFORMED' | 'UNKNOWN_KEY' | 'BAD_SIGNATURE' | 'FINGERPRINT_MISMATCH';

export interface LicenseVerification {
  status: LicenseStatus;
  failure?: LicenseFailure;
  payload?: LicensePayload;
  /** True once `slaExpiresAt` has passed. Operations continue; only updates are disabled. */
  slaExpired: boolean;
  keyId?: string;
}

export interface VerifyLicenseOptions {
  /** keyId -> PEM public key (vendor keys compiled/configured into the appliance) */
  publicKeys: Record<string, string>;
  hardwareFingerprint: string;
  now: Date;
}

/** The exact bytes the vendor signs. */
export function licenseSigningInput(payload: LicensePayload): Uint8Array {
  return utf8Encode(LICENSE_SIGNING_DOMAIN + canonicalizeLicensePayload(payload));
}

/**
 * Pure licence check: structure → vendor signature → hardware binding → support period.
 *
 * Status mapping (graceful enforcement — nothing here ever locks the system):
 *   structure/signature/hardware wrong  → INVALID
 *   support period ended                → SLA_EXPIRED_GRACE (full functionality, renewal banner)
 *   otherwise                           → VALID
 */
export function verifyLicense(file: unknown, options: VerifyLicenseOptions): LicenseVerification {
  const parsed = licenseFileSchema.safeParse(file);
  if (!parsed.success) return { status: 'INVALID', failure: 'MALFORMED', slaExpired: false };
  const { payload, signature } = parsed.data;

  let signatureBytes: Uint8Array;
  try {
    signatureBytes = base64UrlDecode(signature);
  } catch {
    return { status: 'INVALID', failure: 'BAD_SIGNATURE', slaExpired: false };
  }

  const candidates = payload.keyId
    ? Object.entries(options.publicKeys).filter(([id]) => id === payload.keyId)
    : Object.entries(options.publicKeys);
  if (candidates.length === 0)
    return { status: 'INVALID', failure: 'UNKNOWN_KEY', slaExpired: false };

  const message = licenseSigningInput(payload);
  const signer = candidates.find(([, pem]) => ed25519Verify(pem, message, signatureBytes));
  if (!signer) return { status: 'INVALID', failure: 'BAD_SIGNATURE', slaExpired: false };

  if (payload.hardwareFingerprint !== options.hardwareFingerprint.toLowerCase()) {
    return {
      status: 'INVALID',
      failure: 'FINGERPRINT_MISMATCH',
      payload,
      slaExpired: false,
      keyId: signer[0],
    };
  }

  const slaExpired = options.now.getTime() > new Date(payload.slaExpiresAt).getTime();
  return {
    status: slaExpired ? 'SLA_EXPIRED_GRACE' : 'VALID',
    payload,
    slaExpired,
    keyId: signer[0],
  };
}
