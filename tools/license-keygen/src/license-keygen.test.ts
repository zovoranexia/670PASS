import { describe, expect, it } from 'vitest';
import { computeFingerprint, generateKeyPair, issueLicense, verifyLicenseFile } from './index';

const fingerprint = computeFingerprint('0123456789abcdef0123456789abcdef\n', 'salt');
const base = {
  keyId: 'v1',
  licensedOrgName: 'Example Org',
  hardwareFingerprint: fingerprint,
  maxActiveProfiles: 500,
  issuedAt: '2026-01-01T00:00:00.000Z',
  slaExpiresAt: '2027-01-01T00:00:00.000Z',
  features: ['LDAP_SYNC' as const],
};

describe('licence issuing', () => {
  it('produces a 64-hex fingerprint that ignores machine-id whitespace/case', () => {
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(computeFingerprint('0123456789ABCDEF0123456789ABCDEF', 'salt')).toBe(fingerprint);
    expect(computeFingerprint('0123456789abcdef0123456789abcdef', 'other')).not.toBe(fingerprint);
  });

  it('round-trips: issue → verify', () => {
    const pair = generateKeyPair();
    const file = issueLicense({ ...base, privateKeyPem: pair.privateKeyPem });
    const result = verifyLicenseFile(file, pair.publicKeyPem, fingerprint);
    expect(result).toMatchObject({ signatureValid: true, fingerprintMatches: true });
    expect(result.payload?.maxActiveProfiles).toBe(500);
  });

  it('detects tampering and wrong keys / servers', () => {
    const pair = generateKeyPair();
    const file = issueLicense({ ...base, privateKeyPem: pair.privateKeyPem });
    const inflated = { ...file, payload: { ...file.payload, maxActiveProfiles: 5000 } };
    expect(verifyLicenseFile(inflated, pair.publicKeyPem).signatureValid).toBe(false);
    expect(verifyLicenseFile(file, generateKeyPair().publicKeyPem).signatureValid).toBe(false);
    expect(verifyLicenseFile(file, pair.publicKeyPem, 'f'.repeat(64)).fingerprintMatches).toBe(
      false,
    );
    expect(verifyLicenseFile({ nonsense: true }, pair.publicKeyPem).signatureValid).toBe(false);
  });

  it('rejects invalid input', () => {
    const { privateKeyPem } = generateKeyPair();
    expect(() => issueLicense({ ...base, privateKeyPem, hardwareFingerprint: 'nope' })).toThrow();
    expect(() => issueLicense({ ...base, privateKeyPem, maxActiveProfiles: 0 })).toThrow();
    expect(() =>
      issueLicense({ ...base, privateKeyPem, slaExpiresAt: '2025-01-01T00:00:00.000Z' }),
    ).toThrow(/after issuedAt/);
  });
});
