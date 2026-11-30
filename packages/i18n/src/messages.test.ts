/// <reference types="node" />
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  AUDIT_ACTION_VALUES,
  BRAND,
  CARD_STATUS_VALUES,
  CONSUMABLE_LEDGER_REASON_VALUES,
  CONSUMABLE_TYPE_VALUES,
  DYNAMIC_FIELD_VALUES,
  INTEGRATION_CONNECTOR_TYPE_VALUES,
  LICENSE_STATUS_VALUES,
  PERMISSION_VALUES,
  PERSON_CATEGORY_VALUES,
  PERSON_STATUS_VALUES,
  PRINT_AGENT_STATUS_VALUES,
  PRINT_JOB_STATUS_VALUES,
  REPRINT_REASON_VALUES,
  SYNC_RUN_STATUS_VALUES,
  SYNC_SOURCE_VALUES,
  SYSTEM_ROLE_VALUES,
  VERIFICATION_MODE_VALUES,
  VERIFICATION_OUTCOME_VALUES,
} from '@670pass/shared';
import {
  LOCALES,
  MESSAGES,
  createTranslator,
  enumLabel,
  flattenMessages,
  hasMessage,
  interpolate,
  translate,
  type Locale,
} from './index';

const flat = Object.fromEntries(LOCALES.map((l) => [l, flattenMessages(MESSAGES[l])])) as Record<
  Locale,
  Record<string, string>
>;
const enKeys = Object.keys(flat.en).sort();
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('dictionaries', () => {
  it('ships exactly the four required languages with English as default', () => {
    expect([...LOCALES]).toEqual(['en', 'tet', 'pt', 'id']);
  });

  it.each(['tet', 'pt', 'id'] as const)('%s has exactly the same keys as en', (locale) => {
    const keys = Object.keys(flat[locale]).sort();
    expect(keys.filter((k) => !enKeys.includes(k))).toEqual([]); // extra keys
    expect(enKeys.filter((k) => !keys.includes(k))).toEqual([]); // missing keys
  });

  it.each(LOCALES)('%s has no empty values and never echoes a raw key', (locale) => {
    for (const [key, value] of Object.entries(flat[locale])) {
      expect(value.trim(), `${locale}:${key}`).not.toBe('');
      expect(value, `${locale}:${key}`).not.toBe(key);
      expect(value, `${locale}:${key}`).not.toMatch(/\b(TODO|FIXME)\b/);
    }
  });

  it.each(['tet', 'pt', 'id'] as const)(
    '%s keeps the same {placeholders} as en for every key',
    (locale) => {
      for (const key of enKeys) {
        expect(placeholders(flat[locale][key] ?? ''), `${locale}:${key}`).toEqual(
          placeholders(flat.en[key] ?? ''),
        );
      }
    },
  );

  it.each(LOCALES)(
    '%s is safe for ICU MessageFormat (next-intl) and {name} interpolation (nestjs-i18n)',
    (locale) => {
      for (const [key, value] of Object.entries(flat[locale])) {
        const withoutPlaceholders = value.replace(/\{\w+\}/g, '');
        expect(withoutPlaceholders, `${locale}:${key} has a stray brace`).not.toMatch(/[{}]/);
        expect(value, `${locale}:${key} has an apostrophe before a brace`).not.toMatch(/'[{}]/);
      }
    },
  );

  it('translates the headline strings in every language (not just copies of English)', () => {
    const sample = [
      'common.save',
      'common.cancel',
      'nav.dashboard',
      'auth.login',
      'enums.cardStatus.APPROVED',
    ];
    for (const locale of ['tet', 'pt', 'id'] as const) {
      const identical = sample.filter((k) => flat[locale][k] === flat.en[k]);
      expect(identical, `${locale} untranslated: ${identical.join(', ')}`).toEqual([]);
    }
  });

  it('has localised branding text and defaults', () => {
    for (const locale of LOCALES) expect(flat[locale]['app.name']).toBe(BRAND.name);
  });
});

describe('coverage of shared enums, roles and permissions', () => {
  const enumGroups: Array<[string, readonly string[]]> = [
    ['personCategory', PERSON_CATEGORY_VALUES],
    ['personStatus', PERSON_STATUS_VALUES],
    ['syncSource', SYNC_SOURCE_VALUES],
    ['cardStatus', CARD_STATUS_VALUES],
    ['reprintReason', REPRINT_REASON_VALUES],
    ['verificationMode', VERIFICATION_MODE_VALUES],
    ['licenseStatus', LICENSE_STATUS_VALUES],
    ['printJobStatus', PRINT_JOB_STATUS_VALUES],
    ['printAgentStatus', PRINT_AGENT_STATUS_VALUES],
    ['consumableType', CONSUMABLE_TYPE_VALUES],
    ['consumableLedgerReason', CONSUMABLE_LEDGER_REASON_VALUES],
    ['verificationOutcome', VERIFICATION_OUTCOME_VALUES],
    ['syncRunStatus', SYNC_RUN_STATUS_VALUES],
    ['connectorType', INTEGRATION_CONNECTOR_TYPE_VALUES],
    ['auditAction', AUDIT_ACTION_VALUES],
    ['dynamicField', DYNAMIC_FIELD_VALUES],
  ];

  it.each(enumGroups)('every %s value has a label', (group, values) => {
    for (const locale of LOCALES) {
      for (const value of values) {
        expect(flat[locale][`enums.${group}.${value}`], `${locale}:${group}.${value}`).toBeTruthy();
      }
    }
  });

  it('labels every system role, permission resource and permission action', () => {
    const resources = new Set(PERMISSION_VALUES.map((p) => p.split(':')[0]));
    const actions = new Set(PERMISSION_VALUES.map((p) => p.split(':')[1]));
    for (const locale of LOCALES) {
      for (const role of SYSTEM_ROLE_VALUES) {
        expect(flat[locale][`roles.${role}`], `${locale}:${role}`).toBeTruthy();
        expect(
          flat[locale][`roles.descriptions.${role}`],
          `${locale}:${role} description`,
        ).toBeTruthy();
      }
      for (const resource of resources) {
        expect(
          flat[locale][`roles.permissionGroups.${resource}`],
          `${locale}:${resource}`,
        ).toBeTruthy();
      }
      for (const action of actions) {
        expect(
          flat[locale][`roles.permissionActions.${action}`],
          `${locale}:${action}`,
        ).toBeTruthy();
      }
    }
  });

  it('defines every validation.* key referenced by the shared Zod schemas', () => {
    const dir = fileURLToPath(new URL('../../shared/src/', import.meta.url));
    const files = [
      ...readdirSync(`${dir}schemas`)
        .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
        .map((f) => `${dir}schemas/${f}`),
    ];
    const used = new Set<string>();
    for (const file of files) {
      for (const match of readFileSync(file, 'utf8').matchAll(/'(validation\.\w+)'/g))
        used.add(match[1]!);
    }
    expect(used.size).toBeGreaterThan(20);
    for (const locale of LOCALES) {
      const missing = [...used].filter((k) => !flat[locale][k]);
      expect(missing, `${locale} missing validation keys`).toEqual([]);
    }
  });
});

describe('generated Messages type', () => {
  it('is up to date with locales/en.json (run `pnpm --filter @670pass/i18n gen:types`)', () => {
    const script = fileURLToPath(new URL('../scripts/gen-types.mjs', import.meta.url));
    expect(() =>
      execFileSync(process.execPath, [script, '--check'], { stdio: 'pipe' }),
    ).not.toThrow();
  });
});

describe('translate()', () => {
  it('returns localised text and interpolates params', () => {
    expect(translate('en', 'auth.welcome', { name: 'Maria' })).toBe('Welcome, Maria');
    expect(translate('pt', 'auth.welcome', { name: 'Maria' })).toBe('Bem-vindo(a), Maria');
    expect(translate('tet', 'auth.welcome', { name: 'Maria' })).toBe('Bemvindu, Maria');
    expect(translate('id', 'auth.welcome', { name: 'Maria' })).toBe('Selamat datang, Maria');
  });

  it('falls back to the key for unknown messages and leaves unknown placeholders visible', () => {
    expect(translate('pt', 'does.not.exist')).toBe('does.not.exist');
    expect(interpolate('Hello {name} {missing}', { name: 'A' })).toBe('Hello A {missing}');
    expect(hasMessage('cards.title')).toBe(true);
    expect(hasMessage('nope')).toBe(false);
  });

  it('createTranslator and enumLabel work per locale', () => {
    const t = createTranslator('tet');
    expect(t('common.save')).toBe('Rai');
    expect(enumLabel('pt', 'cardStatus', 'ISSUED')).toBe('Entregue');
    expect(enumLabel('id', 'cardStatus', 'REVOKED')).toBe('Dicabut');
    expect(enumLabel('en', 'reprintReason', 'LOST')).toBe('Lost');
  });
});
