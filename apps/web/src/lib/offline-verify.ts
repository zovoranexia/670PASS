/**
 * Offline card verification (OFFLINE_ED25519 mode).
 *
 * The scanner caches the organisation's PUBLIC signing keys and the signed revocation list (CRL)
 * whenever it is online. A scan is then verified entirely on the device: signature → revocation →
 * expiry. Nothing here needs the network or a login session.
 */
import { ed25519 } from './noble';
import {
  base64UrlDecode,
  crlSigningInput,
  decodeOfflineQr,
  isOfflineQr,
  revocationListSchema,
  type OfflineQrPayload,
  type RevocationList,
} from '@670pass/shared';
import { DEFAULT_TIMEZONE } from '@670pass/shared';
import { isExpired } from '@670pass/i18n';

export interface PublicKeyInfo {
  keyId: string;
  publicKeyPem: string;
  active: boolean;
  retiredAt: string | null;
}

export interface CachedKeys {
  fetchedAt: string;
  keys: PublicKeyInfo[];
}

export interface CachedCrl {
  fetchedAt: string;
  crl: RevocationList;
  signature: string;
}

const KEYS_STORE = '670pass.verify.keys';
const CRL_STORE = '670pass.verify.crl';
/** The CRL is considered stale (warning) after this many days */
export const CRL_STALE_DAYS = 3;

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode / storage full: verification still works online */
  }
}

export const verifyCache = {
  keys: () => read<CachedKeys>(KEYS_STORE),
  crl: () => read<CachedCrl>(CRL_STORE),
  saveKeys: (keys: PublicKeyInfo[], now = new Date()) =>
    write(KEYS_STORE, { fetchedAt: now.toISOString(), keys } satisfies CachedKeys),
  saveCrl: (crl: RevocationList, signature: string, now = new Date()) =>
    write(CRL_STORE, { fetchedAt: now.toISOString(), crl, signature } satisfies CachedCrl),
  clear: () => {
    try {
      localStorage.removeItem(KEYS_STORE);
      localStorage.removeItem(CRL_STORE);
    } catch {
      /* ignore */
    }
  },
};

// ───────────────────────── Ed25519 ─────────────────────────

function pemToDer(pem: string): Uint8Array<ArrayBuffer> {
  const b64 = pem.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, '').replace(/\s+/g, '');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Verifies an Ed25519 signature with the browser's WebCrypto when it supports Ed25519 and falls
 * back to a pure-JS implementation otherwise (older browsers).
 */
export async function verifyEd25519(
  publicKeyPem: string,
  message: Uint8Array<ArrayBuffer>,
  signature: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  let der: Uint8Array<ArrayBuffer>;
  try {
    der = pemToDer(publicKeyPem);
  } catch {
    return false;
  }
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    try {
      const key = await crypto.subtle.importKey('spki', der, { name: 'Ed25519' }, false, [
        'verify',
      ]);
      return await crypto.subtle.verify('Ed25519', key, signature, message);
    } catch {
      /* Ed25519 unsupported in this browser → fall through */
    }
  }
  try {
    // an Ed25519 SubjectPublicKeyInfo ends with the raw 32-byte public key
    return await ed25519.verifyAsync(signature, message, der.slice(-32));
  } catch {
    return false;
  }
}

/** Verifies the CRL signature against a cached key set. */
export async function verifyCrl(
  crl: RevocationList,
  signatureB64: string,
  keys: PublicKeyInfo[],
): Promise<boolean> {
  const key = keys.find((k) => k.keyId === crl.keyId);
  if (!key) return false;
  try {
    return await verifyEd25519(
      key.publicKeyPem,
      crlSigningInput(revocationListSchema.parse(crl)),
      base64UrlDecode(signatureB64),
    );
  } catch {
    return false;
  }
}

// ───────────────────────── offline verdict ─────────────────────────

export type OfflineOutcome = 'VALID' | 'EXPIRED' | 'REVOKED' | 'SIGNATURE_INVALID';

export interface OfflineResult {
  outcome: OfflineOutcome;
  payload: OfflineQrPayload | null;
  /** keyId not present in the cache — refresh keys while online */
  unknownKey: boolean;
  /** No revocation list cached: "valid" can only mean "genuine and not expired" */
  crlMissing: boolean;
  /** Age of the cached revocation list in whole days (null when none) */
  crlAgeDays: number | null;
}

export function crlAgeDays(cached: CachedCrl | null, now = new Date()): number | null {
  if (!cached) return null;
  const issued = new Date(cached.crl.issuedAt).getTime();
  const fetched = new Date(cached.fetchedAt).getTime();
  const newest = Math.max(
    Number.isFinite(issued) ? issued : 0,
    Number.isFinite(fetched) ? fetched : 0,
  );
  return Math.max(0, Math.floor((now.getTime() - newest) / 86_400_000));
}

/**
 * Full offline verdict for a scanned offline QR. Throws `OfflineQrError` when the text is not a
 * well-formed 670PASS offline code (callers show "not a 670PASS card").
 */
export async function verifyOfflineQr(
  text: string,
  options: { keys?: CachedKeys | null; crl?: CachedCrl | null; now?: Date; timeZone?: string } = {},
): Promise<OfflineResult> {
  const now = options.now ?? new Date();
  const keys = options.keys === undefined ? verifyCache.keys() : options.keys;
  const crl = options.crl === undefined ? verifyCache.crl() : options.crl;
  const decoded = decodeOfflineQr(text);
  const base = { payload: decoded.payload, crlMissing: !crl, crlAgeDays: crlAgeDays(crl, now) };

  const key = keys?.keys.find((k) => k.keyId === decoded.payload.keyId);
  if (!key) return { ...base, outcome: 'SIGNATURE_INVALID', unknownKey: true };
  const genuine = await verifyEd25519(key.publicKeyPem, decoded.signingInput, decoded.signature);
  if (!genuine) return { ...base, outcome: 'SIGNATURE_INVALID', unknownKey: false };

  if (crl?.crl.revokedSerials.includes(decoded.payload.serial))
    return { ...base, outcome: 'REVOKED', unknownKey: false };
  if (isExpired(decoded.payload.expiry, now, options.timeZone ?? DEFAULT_TIMEZONE))
    return { ...base, outcome: 'EXPIRED', unknownKey: false };
  return { ...base, outcome: 'VALID', unknownKey: false };
}

export { isOfflineQr };
