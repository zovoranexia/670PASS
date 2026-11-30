import { z } from 'zod';
import { isoDateTimeSchema } from './common';

/** Optional feature flags a licence may unlock. */
export const LICENSE_FEATURE_VALUES = [
  'LDAP_SYNC',
  'HYBRID_PUBLIC_VERIFIER',
  'OFFLINE_ED25519',
  'REST_WEBHOOKS',
  'MULTI_PRINT_AGENT',
] as const;
export type LicenseFeature = (typeof LICENSE_FEATURE_VALUES)[number];

/** Payload signed by the vendor (Ed25519) and shipped as a `.lic` file. */
export const licensePayloadSchema = z.object({
  licensedOrgName: z.string().min(1).max(160),
  /** 64 lowercase hex chars (SHA-256 of machine-id + salt). */
  hardwareFingerprint: z
    .string()
    .regex(/^[0-9a-f]{64}$/, { message: 'validation.invalidFingerprint' }),
  maxActiveProfiles: z.number().int().min(1),
  issuedAt: isoDateTimeSchema,
  slaExpiresAt: isoDateTimeSchema,
  features: z.array(z.enum(LICENSE_FEATURE_VALUES)).default([]),
  /** Vendor key id, allows key rotation. */
  keyId: z.string().min(1).max(32).optional(),
});
export type LicensePayload = z.infer<typeof licensePayloadSchema>;

/** The `.lic` file: payload + detached Ed25519 signature (base64url) over the canonical payload. */
export const licenseFileSchema = z.object({
  payload: licensePayloadSchema,
  signature: z.string().min(1),
});
export type LicenseFile = z.infer<typeof licenseFileSchema>;

export const LICENSE_SIGNING_DOMAIN = '670PASS/license/v1\n';

/** Deterministic (sorted-key) JSON used as the signing input for licences. */
export function canonicalizeLicensePayload(payload: LicensePayload): string {
  const parsed = licensePayloadSchema.parse(payload);
  return JSON.stringify({
    features: [...parsed.features].sort(),
    hardwareFingerprint: parsed.hardwareFingerprint,
    issuedAt: parsed.issuedAt,
    keyId: parsed.keyId ?? null,
    licensedOrgName: parsed.licensedOrgName,
    maxActiveProfiles: parsed.maxActiveProfiles,
    slaExpiresAt: parsed.slaExpiresAt,
  });
}
