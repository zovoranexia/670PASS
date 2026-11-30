import { DEFAULT_LANGUAGE, LANGUAGES, isLanguage, type Language } from '@670pass/shared';

export { DEFAULT_LANGUAGE, LANGUAGES, isLanguage, type Language };
export type Locale = Language;
export const LOCALES = LANGUAGES;
export const DEFAULT_LOCALE: Locale = DEFAULT_LANGUAGE;

export interface LocaleMeta {
  /** Label for the top-bar switcher (EN | TET | PT | ID). */
  short: string;
  /** Name of the language in that language. */
  native: string;
  /** English name. */
  english: string;
  /** BCP-47 tag used for the `lang` attribute. Tetum uses its ISO 639-3 code `tet`. */
  htmlLang: string;
  /** Locale handed to `Intl` number formatting (Tetum has no ICU data; see format.ts). */
  intlLocale: string;
}

export const LOCALE_META: Readonly<Record<Locale, LocaleMeta>> = {
  en: { short: 'EN', native: 'English', english: 'English', htmlLang: 'en', intlLocale: 'en-US' },
  tet: { short: 'TET', native: 'Tetun', english: 'Tetum', htmlLang: 'tet', intlLocale: 'en-US' },
  pt: {
    short: 'PT',
    native: 'Português',
    english: 'Portuguese',
    htmlLang: 'pt',
    intlLocale: 'pt-PT',
  },
  id: {
    short: 'ID',
    native: 'Bahasa Indonesia',
    english: 'Indonesian',
    htmlLang: 'id',
    intlLocale: 'id-ID',
  },
};

/** Primary-subtag aliases (ISO 639-1/2/3 and legacy codes) mapped to supported locales. */
const LANGUAGE_ALIASES: Readonly<Record<string, Locale>> = {
  en: 'en',
  eng: 'en',
  tet: 'tet',
  tdt: 'tet', // Tetun Dili
  pt: 'pt',
  por: 'pt',
  id: 'id',
  in: 'id', // legacy Java/Android code for Indonesian
  ind: 'id',
  ms: 'id', // Malay speakers get the closest available language
};

/** Normalise any language tag (`pt-TL`, `PT_br`, `tdt`, `in-ID`) to a supported locale, or null. */
export function normalizeLocale(tag: string | null | undefined): Locale | null {
  if (!tag) return null;
  const primary = tag.trim().toLowerCase().split(/[-_]/)[0];
  return (primary && LANGUAGE_ALIASES[primary]) || null;
}

/**
 * Resolve the best locale from an `Accept-Language` header, honouring q-values.
 * Returns `fallback` when nothing matches.
 */
export function resolveLocale(
  acceptLanguage: string | null | undefined,
  fallback: Locale = DEFAULT_LOCALE,
): Locale {
  return matchAcceptLanguage(acceptLanguage) ?? fallback;
}

/** Like `resolveLocale` but returns null when no supported language is listed. */
export function matchAcceptLanguage(acceptLanguage: string | null | undefined): Locale | null {
  if (!acceptLanguage) return null;
  const candidates = acceptLanguage
    .split(',')
    .map((part, index) => {
      const [tag = '', ...params] = part.trim().split(';');
      const q = params.map((p) => /^\s*q\s*=\s*([\d.]+)\s*$/i.exec(p)?.[1]).find(Boolean);
      const quality = q === undefined ? 1 : Number(q);
      return { tag: tag.trim(), quality: Number.isFinite(quality) ? quality : 0, index };
    })
    .filter((c) => c.tag && c.tag !== '*' && c.quality > 0)
    .sort((a, b) => b.quality - a.quality || a.index - b.index);

  for (const candidate of candidates) {
    const locale = normalizeLocale(candidate.tag);
    if (locale) return locale;
  }
  return null;
}

/**
 * Pick the locale for a request: explicit user preference first, then cookie, then the browser's
 * `Accept-Language`, then the organisation default.
 */
export function pickLocale(options: {
  userPreference?: string | null;
  cookie?: string | null;
  acceptLanguage?: string | null;
  orgDefault?: string | null;
}): Locale {
  return (
    normalizeLocale(options.userPreference) ??
    normalizeLocale(options.cookie) ??
    matchAcceptLanguage(options.acceptLanguage) ??
    normalizeLocale(options.orgDefault) ??
    DEFAULT_LOCALE
  );
}
