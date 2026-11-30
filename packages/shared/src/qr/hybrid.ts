import { z } from 'zod';
import { verificationTokenSchema } from './lan';

/**
 * HYBRID_PUBLIC mode: one-way outbound push to the public verifier. This is the ONLY data that
 * ever leaves the on-premise network — no internal ids, national IDs, phone numbers, etc.
 */
export const PUBLIC_VERIFIER_STATUS_VALUES = ['VALID', 'REVOKED', 'EXPIRED'] as const;
export type PublicVerifierStatus = (typeof PUBLIC_VERIFIER_STATUS_VALUES)[number];

export const hybridPushPayloadSchema = z.object({
  token: verificationTokenSchema,
  cardSerialNo: z.string().min(1).max(64),
  fullName: z.string().min(1).max(120),
  department: z.string().max(120),
  photoThumbnailUrl: z.url().optional(),
  status: z.enum(PUBLIC_VERIFIER_STATUS_VALUES),
  expiryDate: z.iso.date(),
});
export type HybridPushPayload = z.infer<typeof hybridPushPayloadSchema>;

/** Header names used to authenticate the push to the public verifier. */
export const HYBRID_HEADERS = {
  API_KEY: 'x-670pass-key',
  TIMESTAMP: 'x-670pass-timestamp',
  SIGNATURE: 'x-670pass-signature',
} as const;
