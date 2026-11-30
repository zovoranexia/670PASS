import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto';
import {
  LICENSE_FEATURE_VALUES,
  LICENSE_SIGNING_DOMAIN,
  base64UrlDecode,
  base64UrlEncode,
  canonicalizeLicensePayload,
  licensePayloadSchema,
  type LicenseFeature,
  type LicenseFile,
  type LicensePayload,
} from '@670pass/shared';

export { LICENSE_FEATURE_VALUES };
export type { LicenseFeature, LicenseFile, LicensePayload };

export interface KeyPairPem {
  publicKeyPem: string;
  privateKeyPem: string;
}

/** New vendor signing key pair. Keep the private key offline; ship only the public key. */
export function generateKeyPair(): KeyPairPem {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

/** Must stay byte-identical to apps/api/src/licensing/fingerprint.ts. */
export function computeFingerprint(machineId: string, salt: string): string {
  const id = machineId.trim().toLowerCase();
  if (!id) throw new Error('Empty machine id');
  return createHash('sha256').update(`670pass-fp-v1|${id}|${salt}`).digest('hex');
}

function signingInput(payload: LicensePayload): Buffer {
  return Buffer.from(LICENSE_SIGNING_DOMAIN + canonicalizeLicensePayload(payload), 'utf8');
}

export interface IssueOptions {
  privateKeyPem: string;
  keyId: string;
  licensedOrgName: string;
  hardwareFingerprint: string;
  maxActiveProfiles: number;
  /** ISO timestamp; defaults to now */
  issuedAt?: string;
  /** ISO timestamp the support period ends */
  slaExpiresAt: string;
  features?: LicenseFeature[];
}

/** Builds and signs a `.lic` document. Throws a readable error for invalid input. */
export function issueLicense(options: IssueOptions): LicenseFile {
  const payload = licensePayloadSchema.parse({
    licensedOrgName: options.licensedOrgName,
    hardwareFingerprint: options.hardwareFingerprint.toLowerCase(),
    maxActiveProfiles: options.maxActiveProfiles,
    issuedAt: options.issuedAt ?? new Date().toISOString(),
    slaExpiresAt: options.slaExpiresAt,
    features: options.features ?? [],
    keyId: options.keyId,
  });
  if (new Date(payload.slaExpiresAt) <= new Date(payload.issuedAt)) {
    throw new Error('slaExpiresAt must be after issuedAt');
  }
  const signature = sign(null, signingInput(payload), createPrivateKey(options.privateKeyPem));
  return { payload, signature: base64UrlEncode(signature) };
}

export interface VerifyResult {
  signatureValid: boolean;
  fingerprintMatches: boolean | null;
  payload?: LicensePayload;
  error?: string;
}

export function verifyLicenseFile(
  file: unknown,
  publicKeyPem: string,
  expectedFingerprint?: string,
): VerifyResult {
  try {
    const parsed = (file ?? {}) as { payload?: unknown; signature?: unknown };
    const payload = licensePayloadSchema.parse(parsed.payload);
    const signature = base64UrlDecode(String(parsed.signature ?? ''));
    const signatureValid = verify(
      null,
      signingInput(payload),
      createPublicKey(publicKeyPem),
      signature,
    );
    return {
      signatureValid,
      fingerprintMatches: expectedFingerprint
        ? payload.hardwareFingerprint === expectedFingerprint.toLowerCase()
        : null,
      payload,
    };
  } catch (error) {
    return { signatureValid: false, fingerprintMatches: null, error: (error as Error).message };
  }
}
