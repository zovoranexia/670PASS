import { createPrivateKey, sign } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { base64UrlEncode, canonicalizeLicensePayload } from '@670pass/shared';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  computeFingerprint as vendorFingerprint,
  generateKeyPair,
  issueLicense,
} from '@670pass/license-keygen';
import { describe, expect, it } from 'vitest';
import { computeFingerprint, readMachineId } from './fingerprint.js';
import { verifyLicense } from './license-verify.js';

const fingerprint = computeFingerprint('abcdef0123456789abcdef0123456789', 'salt');
const vendor = generateKeyPair();
const NOW = new Date('2026-12-01T00:00:00Z');

const issue = (overrides: Partial<Parameters<typeof issueLicense>[0]> = {}) =>
  issueLicense({
    privateKeyPem: vendor.privateKeyPem,
    keyId: 'v1',
    licensedOrgName: 'Example Org',
    hardwareFingerprint: fingerprint,
    maxActiveProfiles: 250,
    issuedAt: '2026-06-01T00:00:00.000Z',
    slaExpiresAt: '2027-06-01T00:00:00.000Z',
    features: ['LDAP_SYNC'],
    ...overrides,
  });

const options = {
  publicKeys: { v1: vendor.publicKeyPem },
  hardwareFingerprint: fingerprint,
  now: NOW,
};

describe('hardware fingerprint', () => {
  it('matches the vendor tool byte for byte', () => {
    expect(computeFingerprint('ID-1\n', 'x')).toBe(vendorFingerprint('ID-1', 'x'));
  });

  it('reads the machine-id file and explains how to fix a missing one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fp-'));
    const path = join(dir, 'machine-id');
    writeFileSync(path, 'deadbeef\n');
    expect(readMachineId(path)).toBe('deadbeef\n');
    expect(() => readMachineId(join(dir, 'nope'))).toThrow(/Mount the host file read-only/);
    expect(() => computeFingerprint('  ', 'x')).toThrow();
  });
});

describe('licence verification', () => {
  it('VALID for a signed, hardware-bound licence inside its support period', () => {
    const result = verifyLicense(issue(), options);
    expect(result).toMatchObject({ status: 'VALID', slaExpired: false, keyId: 'v1' });
    expect(result.payload?.maxActiveProfiles).toBe(250);
  });

  it('SLA_EXPIRED_GRACE (not INVALID) once the support period has passed', () => {
    const result = verifyLicense(issue({ slaExpiresAt: '2026-11-30T00:00:00.000Z' }), options);
    expect(result).toMatchObject({ status: 'SLA_EXPIRED_GRACE', slaExpired: true });
    expect(result.failure).toBeUndefined();
  });

  it('INVALID for a forged payload, foreign key, other server, unknown key id or junk', () => {
    const file = issue();
    expect(
      verifyLicense({ ...file, payload: { ...file.payload, maxActiveProfiles: 99_999 } }, options),
    ).toMatchObject({
      status: 'INVALID',
      failure: 'BAD_SIGNATURE',
    });
    expect(
      verifyLicense(file, { ...options, publicKeys: { v1: generateKeyPair().publicKeyPem } })
        .failure,
    ).toBe('BAD_SIGNATURE');
    expect(verifyLicense(file, { ...options, hardwareFingerprint: 'f'.repeat(64) }).failure).toBe(
      'FINGERPRINT_MISMATCH',
    );
    expect(
      verifyLicense(file, { ...options, publicKeys: { other: vendor.publicKeyPem } }).failure,
    ).toBe('UNKNOWN_KEY');
    expect(verifyLicense(file, { ...options, publicKeys: {} }).failure).toBe('UNKNOWN_KEY');
    expect(verifyLicense({ nope: 1 }, options).failure).toBe('MALFORMED');
    expect(verifyLicense({ ...file, signature: '***' }, options).failure).toBe('BAD_SIGNATURE');
  });

  it('a signature made without the licence domain prefix is rejected (no cross-protocol replay)', () => {
    const file = issue();
    const rawSignature = sign(
      null,
      Buffer.from(canonicalizeLicensePayload(file.payload), 'utf8'),
      createPrivateKey(vendor.privateKeyPem),
    );
    expect(
      verifyLicense({ ...file, signature: base64UrlEncode(rawSignature) }, options),
    ).toMatchObject({
      status: 'INVALID',
      failure: 'BAD_SIGNATURE',
    });
  });
});
