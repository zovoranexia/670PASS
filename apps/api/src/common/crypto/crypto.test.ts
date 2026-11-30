import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptString, deriveKeys, encryptString, safeEqualHex, sha256Hex } from './aes-gcm.js';
import { CryptoContext } from './contexts.js';
import { CryptoService } from './crypto.service.js';
import { ed25519Sign, ed25519Verify, generateEd25519KeyPair } from './ed25519.js';

const key = randomBytes(32);

describe('AES-256-GCM field encryption', () => {
  it('round-trips unicode text and never repeats a ciphertext', () => {
    const a = encryptString('Maria da Silva — 123456789 ñ', key, 'ctx');
    const b = encryptString('Maria da Silva — 123456789 ñ', key, 'ctx');
    expect(a).not.toBe(b); // random IV
    expect(a).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(decryptString(a, key, 'ctx')).toBe('Maria da Silva — 123456789 ñ');
    expect(a).not.toContain('Maria');
  });

  it('rejects wrong key, wrong context (column swap) and any tampering', () => {
    const envelope = encryptString('secret', key, 'Person.nationalIdNo');
    expect(() => decryptString(envelope, randomBytes(32), 'Person.nationalIdNo')).toThrow();
    expect(() => decryptString(envelope, key, 'User.mfaSecret')).toThrow();

    const parts = envelope.split('.');
    const flipped = Buffer.from(parts[2]!, 'base64url');
    flipped[0] = flipped[0]! ^ 1;
    expect(() =>
      decryptString(
        [parts[0], parts[1], flipped.toString('base64url'), parts[3]].join('.'),
        key,
        'Person.nationalIdNo',
      ),
    ).toThrow();
    expect(() => decryptString('v2.a.b.c', key, 'x')).toThrow(/Unsupported/);
    expect(() => encryptString('x', randomBytes(16), 'x')).toThrow(/32-byte/);
  });

  it('derives independent purpose keys from the master key', () => {
    const master = randomBytes(32);
    const a = deriveKeys(master);
    expect(a.fieldKey.equals(a.indexKey)).toBe(false);
    expect(deriveKeys(master).fieldKey.equals(a.fieldKey)).toBe(true);
    expect(deriveKeys(randomBytes(32)).fieldKey.equals(a.fieldKey)).toBe(false);
  });

  it('hex helpers', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(safeEqualHex('ab'.repeat(32), 'ab'.repeat(32))).toBe(true);
    expect(safeEqualHex('ab'.repeat(32), 'cd'.repeat(32))).toBe(false);
    expect(safeEqualHex('ab', 'abab')).toBe(false);
    expect(safeEqualHex('', '')).toBe(false);
  });
});

describe('CryptoService', () => {
  const service = new CryptoService({ masterKey: randomBytes(32) } as never);

  it('encrypts per context and produces stable, normalised blind indexes', () => {
    const enc = service.encrypt('1234567890', CryptoContext.personNationalId);
    expect(service.decrypt(enc, CryptoContext.personNationalId)).toBe('1234567890');
    expect(() => service.decrypt(enc, CryptoContext.userMfaSecret)).toThrow();

    const idx = service.blindIndex(' ABC-123 ', CryptoContext.personNationalId);
    expect(idx).toMatch(/^[0-9a-f]{64}$/);
    expect(service.blindIndex('abc-123', CryptoContext.personNationalId)).toBe(idx);
    expect(service.blindIndex('abc-123', CryptoContext.userMfaSecret)).not.toBe(idx);
  });
});

describe('Ed25519', () => {
  it('signs, verifies and rejects forgeries without throwing', () => {
    const pair = generateEd25519KeyPair();
    const message = new TextEncoder().encode('670P1 payload');
    const signature = ed25519Sign(pair.privateKeyPem, message);
    expect(signature).toHaveLength(64);
    expect(ed25519Verify(pair.publicKeyPem, message, signature)).toBe(true);
    expect(ed25519Verify(pair.publicKeyPem, new TextEncoder().encode('other'), signature)).toBe(
      false,
    );
    expect(ed25519Verify(generateEd25519KeyPair().publicKeyPem, message, signature)).toBe(false);
    expect(ed25519Verify('not a key', message, signature)).toBe(false);
    expect(ed25519Verify(pair.publicKeyPem, message, new Uint8Array(3))).toBe(false);
  });
});
