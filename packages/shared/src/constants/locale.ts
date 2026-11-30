/** Supported UI / API / document languages. English is the default. */
export const LANGUAGES = ['en', 'tet', 'pt', 'id'] as const;
export type Language = (typeof LANGUAGES)[number];

export const DEFAULT_LANGUAGE: Language = 'en';

/** System-wide default timezone. Timor-Leste is UTC+09:00 all year (no DST). */
export const DEFAULT_TIMEZONE = 'Asia/Dili';
export const DILI_UTC_OFFSET_MINUTES = 9 * 60;

/** Default currency for consumable / cost reporting. */
export const DEFAULT_CURRENCY = 'USD';

/** Cookie persisting the UI language (name matches the next-intl default). */
export const LOCALE_COOKIE_NAME = 'NEXT_LOCALE';

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (LANGUAGES as readonly string[]).includes(value);
}
