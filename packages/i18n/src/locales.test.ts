import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCALE,
  LOCALE_META,
  LOCALES,
  normalizeLocale,
  pickLocale,
  resolveLocale,
} from './locales';

describe('locale resolution', () => {
  it('defaults to English and exposes switcher labels EN | TET | PT | ID', () => {
    expect(DEFAULT_LOCALE).toBe('en');
    expect(LOCALES.map((l) => LOCALE_META[l].short)).toEqual(['EN', 'TET', 'PT', 'ID']);
  });

  it('normalises region variants and legacy codes', () => {
    expect(normalizeLocale('pt-TL')).toBe('pt');
    expect(normalizeLocale('PT_br')).toBe('pt');
    expect(normalizeLocale('tdt')).toBe('tet');
    expect(normalizeLocale('in-ID')).toBe('id');
    expect(normalizeLocale('en-GB')).toBe('en');
    expect(normalizeLocale('fr')).toBeNull();
    expect(normalizeLocale(null)).toBeNull();
  });

  it('honours Accept-Language q-values and order', () => {
    expect(resolveLocale('fr;q=0.9, id;q=0.8, pt;q=0.7')).toBe('id');
    expect(resolveLocale('pt-TL,tet;q=0.9,en;q=0.5')).toBe('pt');
    expect(resolveLocale('tet;q=0.4, en;q=0.9')).toBe('en');
    expect(resolveLocale('de, fr')).toBe('en');
    expect(resolveLocale('de', 'tet')).toBe('tet');
    expect(resolveLocale(undefined)).toBe('en');
    expect(resolveLocale('*')).toBe('en');
  });

  it('prefers user preference, then cookie, then browser, then organisation default', () => {
    expect(pickLocale({ userPreference: 'tet', cookie: 'pt', acceptLanguage: 'id' })).toBe('tet');
    expect(pickLocale({ cookie: 'pt', acceptLanguage: 'id' })).toBe('pt');
    expect(pickLocale({ acceptLanguage: 'id,en;q=0.5', orgDefault: 'pt' })).toBe('id');
    expect(pickLocale({ acceptLanguage: 'de', orgDefault: 'pt' })).toBe('pt');
    expect(pickLocale({})).toBe('en');
  });
});
