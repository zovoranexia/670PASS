import { describe, expect, it } from 'vitest';
import { cardRejectSchema, cardReprintSchema } from './card';
import { createEmptyDesign, designDocumentSchema } from './design';
import { canonicalizeLicensePayload, licensePayloadSchema } from './license';
import { integrationPersonStatusSchema, personCreateSchema } from './person';
import { passwordSchema } from './auth';
import { systemSettingsSchema } from './settings';
import { ldapConfigSchema, ldapTestOverrideSchema } from './integration';

describe('partial schemas must not re-apply defaults', () => {
  it('an empty LDAP test override stays empty (so saved settings are never overridden)', () => {
    expect(ldapTestOverrideSchema.parse({})).toEqual({});
    expect(ldapTestOverrideSchema.parse({ host: 'ad.example.org' })).toEqual({
      host: 'ad.example.org',
    });
    // ...which is exactly what `ldapConfigSchema.partial()` would get wrong:
    expect(ldapConfigSchema.partial().parse({})).toMatchObject({ port: 636, useLdaps: true });
  });
});

const uuid = '3f2b8c1e-5a47-4d9b-8e21-0c6f7a9d1b34';

describe('password policy', () => {
  it('accepts strong and rejects weak passwords', () => {
    expect(passwordSchema.safeParse('Str0ng!Passw0rd').success).toBe(true);
    expect(passwordSchema.safeParse('short1!A').success).toBe(false);
    expect(passwordSchema.safeParse('alllowercase123!').success).toBe(false);
    expect(passwordSchema.safeParse('NoSymbolsHere123').success).toBe(false);
  });
});

describe('person schemas', () => {
  const base = {
    employeeOrMemberNo: 'EMP-001',
    fullName: '  Maria da Silva ',
    departmentId: uuid,
    category: 'PERMANENT_STAFF',
  };

  it('trims, validates and nulls empty optionals', () => {
    const parsed = personCreateSchema.parse({ ...base, email: '', phone: '', titleOrRank: '' });
    expect(parsed.fullName).toBe('Maria da Silva');
    expect(parsed.email).toBeNull();
    expect(parsed.titleOrRank).toBeNull();
  });

  it('rejects a contract ending before the join date and bad numbers', () => {
    const r = personCreateSchema.safeParse({
      ...base,
      joinDate: '2026-05-01',
      contractEndDate: '2026-01-01',
    });
    expect(r.success).toBe(false);
    expect(
      personCreateSchema.safeParse({ ...base, employeeOrMemberNo: 'bad number!' }).success,
    ).toBe(false);
  });

  it('integration status payload needs an identifier', () => {
    expect(integrationPersonStatusSchema.safeParse({ status: 'RESIGNED' }).success).toBe(false);
    expect(
      integrationPersonStatusSchema.safeParse({ status: 'RESIGNED', externalId: 'x1' }).success,
    ).toBe(true);
  });
});

describe('card schemas', () => {
  it('requires a meaningful rejection reason', () => {
    expect(cardRejectSchema.safeParse({ reason: 'no' }).success).toBe(false);
    expect(cardRejectSchema.safeParse({ reason: 'Photo is blurry' }).success).toBe(true);
  });

  it('requires a valid reprint reason (NEW_ISSUE is not a reprint)', () => {
    expect(cardReprintSchema.safeParse({ previousCardId: uuid, reason: 'LOST' }).success).toBe(
      true,
    );
    expect(cardReprintSchema.safeParse({ previousCardId: uuid, reason: 'NEW_ISSUE' }).success).toBe(
      false,
    );
    expect(cardReprintSchema.safeParse({ previousCardId: uuid }).success).toBe(false);
  });
});

describe('system settings', () => {
  const base = { orgName: 'Org', orgShortName: 'ORG', idNumberPrefix: 'org' };

  it('applies defaults and normalises the prefix', () => {
    const s = systemSettingsSchema.parse(base);
    expect(s.idNumberPrefix).toBe('ORG');
    expect(s.defaultLanguage).toBe('en');
    expect(s.timezone).toBe('Asia/Dili');
    expect(s.verificationMode).toBe('LAN_ONLY');
    expect(s.enforceStrictMakerChecker).toBe(true);
    expect(s.primaryColor).toBe('#0B4F5C');
  });

  it('requires an https endpoint for HYBRID_PUBLIC and a real timezone', () => {
    expect(
      systemSettingsSchema.safeParse({ ...base, verificationMode: 'HYBRID_PUBLIC' }).success,
    ).toBe(false);
    expect(
      systemSettingsSchema.safeParse({
        ...base,
        verificationMode: 'HYBRID_PUBLIC',
        hybridPublicEndpoint: 'https://verify.org.tl',
      }).success,
    ).toBe(true);
    expect(
      systemSettingsSchema.safeParse({ ...base, hybridPublicEndpoint: 'http://verify.org.tl' })
        .success,
    ).toBe(false);
    expect(systemSettingsSchema.safeParse({ ...base, timezone: 'Mars/Olympus' }).success).toBe(
      false,
    );
  });
});

describe('license payload', () => {
  const payload = {
    licensedOrgName: 'Org',
    hardwareFingerprint: 'a'.repeat(64),
    maxActiveProfiles: 500,
    issuedAt: '2026-01-01T00:00:00Z',
    slaExpiresAt: '2027-01-01T00:00:00Z',
    features: ['LDAP_SYNC', 'HYBRID_PUBLIC_VERIFIER'],
  };

  it('validates and canonicalises deterministically regardless of feature order', () => {
    const a = canonicalizeLicensePayload(licensePayloadSchema.parse(payload));
    const b = canonicalizeLicensePayload(
      licensePayloadSchema.parse({ ...payload, features: [...payload.features].reverse() }),
    );
    expect(a).toBe(b);
    expect(licensePayloadSchema.safeParse({ ...payload, hardwareFingerprint: 'xyz' }).success).toBe(
      false,
    );
  });
});

describe('card design document', () => {
  it('creates an empty design with defaults', () => {
    const d = createEmptyDesign();
    expect(d.version).toBe(1);
    expect(d.layers).toEqual([]);
    expect(d.background.color).toBe('#FFFFFF');
  });

  it('parses a typical card and applies layer defaults', () => {
    const doc = designDocumentSchema.parse({
      layers: [
        { id: 'photo', type: 'photo', xMm: 5, yMm: 10, widthMm: 24, heightMm: 30, shape: 'circle' },
        {
          id: 'name',
          type: 'text',
          xMm: 35,
          yMm: 12,
          widthMm: 45,
          heightMm: 8,
          text: '{{fullName}}',
        },
        { id: 'qr', type: 'qr', xMm: 60, yMm: 30, widthMm: 20, heightMm: 20 },
        { id: 'bc', type: 'barcode', xMm: 5, yMm: 45, widthMm: 40, heightMm: 6 },
      ],
    });
    expect(doc.layers).toHaveLength(4);
    const text = doc.layers[1];
    expect(text?.type === 'text' && text.fontSizePt).toBe(9);
  });

  it('rejects duplicate layer ids and unknown layer types', () => {
    const layer = { id: 'a', type: 'shape', xMm: 0, yMm: 0, widthMm: 1, heightMm: 1 };
    expect(designDocumentSchema.safeParse({ layers: [layer, layer] }).success).toBe(false);
    expect(designDocumentSchema.safeParse({ layers: [{ ...layer, type: 'video' }] }).success).toBe(
      false,
    );
  });
});
