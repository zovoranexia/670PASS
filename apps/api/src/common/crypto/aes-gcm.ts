import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/**
 * AES-256-GCM field encryption.
 *
 * Envelope format:  v1.<iv>.<ciphertext>.<tag>   (each part base64url)
 * The `context` (e.g. "Person.nationalIdNo") is bound as AAD, so a ciphertext copied into a
 * different column or table fails authentication instead of decrypting silently.
 */
const VERSION = 'v1';
const IV_BYTES = 12;

export function encryptString(plaintext: string, key: Buffer, context: string): string {
  if (key.length !== 32) throw new Error('AES-256-GCM requires a 32-byte key');
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString('base64url'),
    ciphertext.toString('base64url'),
    tag.toString('base64url'),
  ].join('.');
}

export function decryptString(envelope: string, key: Buffer, context: string): string {
  if (key.length !== 32) throw new Error('AES-256-GCM requires a 32-byte key');
  const parts = envelope.split('.');
  if (parts.length !== 4 || parts[0] !== VERSION)
    throw new Error('Unsupported ciphertext envelope');
  const iv = Buffer.from(parts[1]!, 'base64url');
  const ciphertext = Buffer.from(parts[2]!, 'base64url');
  const tag = Buffer.from(parts[3]!, 'base64url');
  if (iv.length !== IV_BYTES || tag.length !== 16) throw new Error('Malformed ciphertext envelope');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(context, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/**
 * Binary variant for stored files (photos, signatures).
 * Layout: "670E1" | iv (12) | tag (16) | ciphertext. `aad` should be the object key so a blob
 * copied to another key fails authentication.
 */
const FILE_MAGIC = Buffer.from('670E1');

export function encryptBytes(plain: Buffer, key: Buffer, aad: string): Buffer {
  if (key.length !== 32) throw new Error('AES-256-GCM requires a 32-byte key');
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([FILE_MAGIC, iv, cipher.getAuthTag(), ciphertext]);
}

export function decryptBytes(blob: Buffer, key: Buffer, aad: string): Buffer {
  if (key.length !== 32) throw new Error('AES-256-GCM requires a 32-byte key');
  const header = FILE_MAGIC.length + IV_BYTES + 16;
  if (blob.length < header || !blob.subarray(0, FILE_MAGIC.length).equals(FILE_MAGIC)) {
    throw new Error('Not an encrypted 670PASS object');
  }
  const iv = blob.subarray(FILE_MAGIC.length, FILE_MAGIC.length + IV_BYTES);
  const tag = blob.subarray(FILE_MAGIC.length + IV_BYTES, header);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(blob.subarray(header)), decipher.final()]);
}

export interface DerivedKeys {
  /** Encrypts database fields (national IDs, TOTP secrets, LDAP bind passwords, ...) */
  fieldKey: Buffer;
  /** Keys the HMAC blind indexes */
  indexKey: Buffer;
}

/** Splits the single environment master key into independent purpose keys (HKDF-SHA256). */
export function deriveKeys(masterKey: Buffer): DerivedKeys {
  const derive = (info: string) =>
    Buffer.from(hkdfSync('sha256', masterKey, Buffer.alloc(0), `670pass/${info}`, 32));
  return { fieldKey: derive('field-encryption/v1'), indexKey: derive('blind-index/v1') };
}

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function hmacSha256Hex(key: Buffer | string, value: string): string {
  return createHmac('sha256', key).update(value).digest('hex');
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb);
}
