// @vitest-environment node
import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  base64UrlEncode,
  crlSigningInput,
  encodeOfflineQr,
  offlineQrSigningInput,
  type OfflineQrPayload,
  type RevocationList,
} from '@670pass/shared';
import {
  crlAgeDays,
  verifyCrl,
  verifyEd25519,
  verifyOfflineQr,
  type CachedCrl,
  type CachedKeys,
} from '@/lib/offline-verify';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');
const pem = (k: typeof publicKey) => k.export({ type: 'spki', format: 'pem' }).toString();

const NOW = new Date('2026-11-30T03:00:00Z'); // 12:00 in Dili
const keys: CachedKeys = {
  fetchedAt: NOW.toISOString(),
  keys: [{ keyId: 'k1', publicKeyPem: pem(publicKey), active: true, retiredAt: null }],
};

const payload = (over: Partial<OfflineQrPayload> = {}): OfflineQrPayload => ({
  v: 1,
  serial: 'PASS-2026-000007',
  name: 'Maria da Silva',
  dept: 'Human Resources',
  expiry: '2029-11-30',
  keyId: 'k1',
  ...over,
});

function qrFor(p: OfflineQrPayload, signer = privateKey) {
  const signature = sign(null, Buffer.from(offlineQrSigningInput(p)), signer);
  return encodeOfflineQr(p, new Uint8Array(signature));
}

function crlWith(
  serials: string[],
  issuedAt = NOW.toISOString(),
): { cached: CachedCrl; crl: RevocationList; signature: string } {
  const crl: RevocationList = { v: 1, keyId: 'k1', issuedAt, revokedSerials: serials };
  const signature = base64UrlEncode(
    new Uint8Array(sign(null, Buffer.from(crlSigningInput(crl)), privateKey)),
  );
  return { cached: { fetchedAt: issuedAt, crl, signature }, crl, signature };
}

describe('verifyOfflineQr', () => {
  it('accepts a genuine, unexpired, unrevoked card', async () => {
    const r = await verifyOfflineQr(qrFor(payload()), { keys, crl: crlWith([]).cached, now: NOW });
    expect(r.outcome).toBe('VALID');
    expect(r.payload?.name).toBe('Maria da Silva');
    expect(r.crlMissing).toBe(false);
    expect(r.unknownKey).toBe(false);
  });

  it('rejects a payload that was altered after signing', async () => {
    const good = qrFor(payload());
    const [prefix, , sig] = good.split('.');
    const forgedBody = base64UrlEncode(
      new TextEncoder().encode(JSON.stringify(payload({ name: 'Mallory' }))),
    );
    const r = await verifyOfflineQr(`${prefix}.${forgedBody}.${sig}`, {
      keys,
      crl: null,
      now: NOW,
    });
    expect(r.outcome).toBe('SIGNATURE_INVALID');
  });

  it('rejects a card signed with a different key', async () => {
    const r = await verifyOfflineQr(qrFor(payload(), other.privateKey), {
      keys,
      crl: null,
      now: NOW,
    });
    expect(r.outcome).toBe('SIGNATURE_INVALID');
    expect(r.unknownKey).toBe(false);
  });

  it('reports an unknown signing key so the operator refreshes the cache', async () => {
    const r = await verifyOfflineQr(qrFor(payload({ keyId: 'k9' })), { keys, crl: null, now: NOW });
    expect(r.outcome).toBe('SIGNATURE_INVALID');
    expect(r.unknownKey).toBe(true);
  });

  it('detects revoked cards from the cached revocation list', async () => {
    const r = await verifyOfflineQr(qrFor(payload()), {
      keys,
      crl: crlWith(['PASS-2026-000007']).cached,
      now: NOW,
    });
    expect(r.outcome).toBe('REVOKED');
  });

  it('treats a card as valid through the end of its expiry day in Asia/Dili', async () => {
    const qr = qrFor(payload({ expiry: '2026-11-30' }));
    expect(
      (await verifyOfflineQr(qr, { keys, crl: null, now: new Date('2026-11-30T14:59:00Z') }))
        .outcome,
    ).toBe('VALID'); // 23:59 Dili
    expect(
      (await verifyOfflineQr(qr, { keys, crl: null, now: new Date('2026-11-30T15:01:00Z') }))
        .outcome,
    ).toBe('EXPIRED'); // 00:01 next day
  });

  it('flags a missing revocation list and ages a cached one', async () => {
    const none = await verifyOfflineQr(qrFor(payload()), { keys, crl: null, now: NOW });
    expect(none.outcome).toBe('VALID');
    expect(none.crlMissing).toBe(true);
    expect(none.crlAgeDays).toBeNull();

    const old = crlWith([], '2026-11-24T03:00:00Z').cached;
    expect(crlAgeDays(old, NOW)).toBe(6);
  });

  it('throws for text that is not a 670PASS offline code', async () => {
    await expect(
      verifyOfflineQr('https://example.org/verify/abc', { keys, crl: null }),
    ).rejects.toThrow();
    await expect(verifyOfflineQr('670P1.not-base64!.sig', { keys, crl: null })).rejects.toThrow();
  });
});

describe('verifyCrl', () => {
  it('accepts a correctly signed list and rejects tampering or an unknown key', async () => {
    const { crl, signature } = crlWith(['A', 'B']);
    expect(await verifyCrl(crl, signature, keys.keys)).toBe(true);
    expect(await verifyCrl({ ...crl, revokedSerials: ['A'] }, signature, keys.keys)).toBe(false);
    expect(await verifyCrl({ ...crl, keyId: 'zz' }, signature, keys.keys)).toBe(false);
  });
});

describe('verifyEd25519 fallback', () => {
  it('falls back to the pure-JS implementation when WebCrypto lacks Ed25519', async () => {
    const message = new TextEncoder().encode('hello 670PASS');
    const signature = new Uint8Array(sign(null, Buffer.from(message), privateKey));
    const spy = vi
      .spyOn(globalThis.crypto.subtle, 'importKey')
      .mockRejectedValue(new DOMException('unsupported', 'NotSupportedError'));
    expect(await verifyEd25519(pem(publicKey), message, signature)).toBe(true);
    expect(
      await verifyEd25519(pem(publicKey), new TextEncoder().encode('tampered'), signature),
    ).toBe(false);
    expect(spy).toHaveBeenCalled();
  });

  it('returns false for a malformed key instead of throwing', async () => {
    expect(await verifyEd25519('not a pem', new Uint8Array(3), new Uint8Array(64))).toBe(false);
  });
});
