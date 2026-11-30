import { describe, expect, it } from 'vitest';
import { base64UrlDecode, base64UrlEncode } from './base64url';
import { hybridPushPayloadSchema } from './hybrid';
import { buildVerifyUrl, extractVerificationToken } from './lan';
import {
  OfflineQrError,
  canonicalizeCrl,
  crlSigningInput,
  decodeOfflineQr,
  encodeOfflineQr,
  isOfflineQr,
  offlineQrSigningInput,
  type OfflineQrPayload,
} from './offline';

const payload: OfflineQrPayload = {
  v: 1,
  serial: 'KTN-2026-000042',
  name: 'Maria da Silva',
  dept: 'Finance',
  expiry: '2028-12-31',
  keyId: 'k1',
};

describe('base64url', () => {
  it('round-trips arbitrary bytes of every length', () => {
    for (let len = 0; len < 70; len++) {
      const bytes = Uint8Array.from({ length: len }, (_, i) => (i * 37 + 11) & 255);
      const encoded = base64UrlEncode(bytes);
      expect(encoded).not.toMatch(/[+/=]/);
      expect(Array.from(base64UrlDecode(encoded))).toEqual(Array.from(bytes));
    }
  });

  it('matches the platform btoa implementation', () => {
    const bytes = Uint8Array.from([0xfb, 0xff, 0xfe, 0x01, 0x02]);
    const expected = btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(base64UrlEncode(bytes)).toBe(expected);
  });

  it('rejects padding, whitespace and bad lengths', () => {
    expect(() => base64UrlDecode('abcd=')).toThrow();
    expect(() => base64UrlDecode('ab cd')).toThrow();
    expect(() => base64UrlDecode('a')).toThrow();
    expect(() => base64UrlDecode('a+b/')).toThrow();
  });
});

describe('offline Ed25519 QR', () => {
  it('encodes, decodes and verifies with WebCrypto Ed25519', async () => {
    const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
    const signature = new Uint8Array(
      await crypto.subtle.sign('Ed25519', keys.privateKey, offlineQrSigningInput(payload)),
    );
    const qr = encodeOfflineQr(payload, signature);
    expect(qr.startsWith('670P1.')).toBe(true);
    expect(isOfflineQr(qr)).toBe(true);
    expect(qr).not.toMatch(/employee/i);

    const decoded = decodeOfflineQr(qr);
    expect(decoded.payload).toEqual(payload);
    const ok = await crypto.subtle.verify(
      'Ed25519',
      keys.publicKey,
      decoded.signature,
      decoded.signingInput,
    );
    expect(ok).toBe(true);
  });

  it('detects tampering of the payload', async () => {
    const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
    const signature = new Uint8Array(
      await crypto.subtle.sign('Ed25519', keys.privateKey, offlineQrSigningInput(payload)),
    );
    const forged = encodeOfflineQr({ ...payload, expiry: '2099-01-01' }, signature);
    const decoded = decodeOfflineQr(forged);
    const ok = await crypto.subtle.verify(
      'Ed25519',
      keys.publicKey,
      decoded.signature,
      decoded.signingInput,
    );
    expect(ok).toBe(false);
  });

  it('rejects malformed input with typed errors', () => {
    const code = (text: string) => {
      try {
        decodeOfflineQr(text);
      } catch (e) {
        return e instanceof OfflineQrError ? e.code : 'other';
      }
      return 'none';
    };
    expect(code('https://example.com')).toBe('BAD_FORMAT');
    expect(code('670P1.AAAA.BBBB')).toBe('BAD_PAYLOAD');
    const good = encodeOfflineQr(payload, new Uint8Array(64));
    const parts = good.split('.');
    expect(code(`${parts[0]}.${parts[1]}.${base64UrlEncode(new Uint8Array(10))}`)).toBe(
      'BAD_SIGNATURE_LENGTH',
    );
    expect(() => encodeOfflineQr(payload, new Uint8Array(10))).toThrow();
  });

  it('keeps the CRL canonical form order-independent and domain separated', () => {
    const base = { v: 1 as const, keyId: 'k1', issuedAt: '2026-11-30T00:00:00Z' };
    const a = canonicalizeCrl({ ...base, revokedSerials: ['B', 'A'] });
    const b = canonicalizeCrl({ ...base, revokedSerials: ['A', 'B'] });
    expect(a).toBe(b);
    const crlBytes = new TextDecoder().decode(crlSigningInput({ ...base, revokedSerials: ['A'] }));
    const qrBytes = new TextDecoder().decode(offlineQrSigningInput(payload));
    expect(crlBytes.startsWith('670PASS/crl/v1')).toBe(true);
    expect(qrBytes.startsWith('670PASS/offline-qr/v1')).toBe(true);
  });
});

describe('LAN verification URLs', () => {
  const token = '3f2b8c1e-5a47-4d9b-8e21-0c6f7a9d1b34';

  it('builds and parses verify URLs', () => {
    const url = buildVerifyUrl('https://670pass.org.local/', token);
    expect(url).toBe(`https://670pass.org.local/verify/${token}`);
    expect(extractVerificationToken(url)).toBe(token);
    expect(extractVerificationToken(token.toUpperCase())).toBe(token);
    expect(extractVerificationToken('https://x.local/verify/not-a-token')).toBeNull();
    expect(extractVerificationToken('garbage')).toBeNull();
  });
});

describe('hybrid public payload', () => {
  it('only accepts the whitelisted fields and strips everything else', () => {
    const parsed = hybridPushPayloadSchema.parse({
      token: '3f2b8c1e-5a47-4d9b-8e21-0c6f7a9d1b34',
      cardSerialNo: 'KTN-2026-000042',
      fullName: 'Maria da Silva',
      department: 'Finance',
      status: 'VALID',
      expiryDate: '2028-12-31',
      nationalIdNo: '1234567890',
      phone: '+67077000000',
    });
    expect(Object.keys(parsed).sort()).toEqual([
      'cardSerialNo',
      'department',
      'expiryDate',
      'fullName',
      'status',
      'token',
    ]);
  });
});
