import { z } from 'zod';
import { base64UrlDecode, base64UrlEncode, utf8Decode, utf8Encode } from './base64url';

/**
 * OFFLINE_ED25519 verification mode.
 *
 * QR text layout:   670P1.<base64url(canonical JSON payload)>.<base64url(64-byte Ed25519 signature)>
 * The payload never contains employee/member numbers or national IDs — only the card serial.
 * The signature covers `OFFLINE_QR_DOMAIN + canonicalJSON` so it can never be replayed as another
 * kind of signed message (CRL, licence file, ...).
 */
export const OFFLINE_QR_PREFIX = '670P1';
export const OFFLINE_QR_DOMAIN = '670PASS/offline-qr/v1\n';
export const CRL_DOMAIN = '670PASS/crl/v1\n';
export const ED25519_SIGNATURE_BYTES = 64;

export const offlineQrPayloadSchema = z.object({
  v: z.literal(1),
  serial: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  dept: z.string().max(120),
  expiry: z.iso.date(),
  keyId: z.string().min(1).max(32),
});
export type OfflineQrPayload = z.infer<typeof offlineQrPayloadSchema>;

/** Deterministic serialisation: fixed key order, no whitespace. */
export function canonicalizeOfflinePayload(payload: OfflineQrPayload): string {
  return JSON.stringify({
    v: payload.v,
    serial: payload.serial,
    name: payload.name,
    dept: payload.dept,
    expiry: payload.expiry,
    keyId: payload.keyId,
  });
}

/** Bytes that are signed / verified with Ed25519. */
export function offlineQrSigningInput(payload: OfflineQrPayload): Uint8Array<ArrayBuffer> {
  return utf8Encode(
    OFFLINE_QR_DOMAIN + canonicalizeOfflinePayload(offlineQrPayloadSchema.parse(payload)),
  );
}

export function encodeOfflineQr(payload: OfflineQrPayload, signature: Uint8Array): string {
  if (signature.length !== ED25519_SIGNATURE_BYTES) {
    throw new Error(`Ed25519 signature must be ${ED25519_SIGNATURE_BYTES} bytes`);
  }
  const parsed = offlineQrPayloadSchema.parse(payload);
  return [
    OFFLINE_QR_PREFIX,
    base64UrlEncode(utf8Encode(canonicalizeOfflinePayload(parsed))),
    base64UrlEncode(signature),
  ].join('.');
}

export type OfflineQrErrorCode = 'BAD_FORMAT' | 'BAD_PAYLOAD' | 'BAD_SIGNATURE_LENGTH';

export class OfflineQrError extends Error {
  constructor(
    public readonly code: OfflineQrErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'OfflineQrError';
  }
}

export interface DecodedOfflineQr {
  payload: OfflineQrPayload;
  signature: Uint8Array<ArrayBuffer>;
  /** Re-canonicalised bytes to hand to `crypto.verify` / WebCrypto Ed25519 `verify`. */
  signingInput: Uint8Array<ArrayBuffer>;
}

/** Parses and structurally validates scanned text. Does NOT verify the signature. */
export function decodeOfflineQr(text: string): DecodedOfflineQr {
  const parts = text.trim().split('.');
  if (parts.length !== 3 || parts[0] !== OFFLINE_QR_PREFIX) {
    throw new OfflineQrError('BAD_FORMAT', 'Not a 670PASS offline QR code');
  }
  let payload: OfflineQrPayload;
  let signature: Uint8Array<ArrayBuffer>;
  try {
    const json: unknown = JSON.parse(utf8Decode(base64UrlDecode(parts[1]!)));
    payload = offlineQrPayloadSchema.parse(json);
    signature = base64UrlDecode(parts[2]!);
  } catch {
    throw new OfflineQrError('BAD_PAYLOAD', 'Malformed offline QR payload');
  }
  if (signature.length !== ED25519_SIGNATURE_BYTES) {
    throw new OfflineQrError('BAD_SIGNATURE_LENGTH', 'Invalid signature length');
  }
  return { payload, signature, signingInput: offlineQrSigningInput(payload) };
}

export function isOfflineQr(text: string): boolean {
  return text.trim().startsWith(`${OFFLINE_QR_PREFIX}.`);
}

/**
 * Certificate Revocation List cached by the offline scanner PWA whenever it is online.
 * The `signature` (base64url, Ed25519) covers `CRL_DOMAIN + canonicalizeCrl(crl)`.
 */
export const revocationListSchema = z.object({
  v: z.literal(1),
  keyId: z.string().min(1).max(32),
  issuedAt: z.iso.datetime(),
  revokedSerials: z.array(z.string().min(1).max(64)),
});
export type RevocationList = z.infer<typeof revocationListSchema>;

export const signedRevocationListSchema = z.object({
  crl: revocationListSchema,
  signature: z.string().min(1),
});
export type SignedRevocationList = z.infer<typeof signedRevocationListSchema>;

export function canonicalizeCrl(crl: RevocationList): string {
  return JSON.stringify({
    v: crl.v,
    keyId: crl.keyId,
    issuedAt: crl.issuedAt,
    revokedSerials: [...crl.revokedSerials].sort(),
  });
}

export function crlSigningInput(crl: RevocationList): Uint8Array<ArrayBuffer> {
  return utf8Encode(CRL_DOMAIN + canonicalizeCrl(revocationListSchema.parse(crl)));
}
