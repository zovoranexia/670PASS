import en from '../locales/en.json';
import tet from '../locales/tet.json';
import pt from '../locales/pt.json';
import id from '../locales/id.json';
import { DEFAULT_LOCALE, type Locale } from './locales';

/** Shape of every dictionary. `tet`, `pt` and `id` must match `en` exactly (enforced by the compiler). */
export type Messages = typeof en;

type Leaves<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? `${Prefix}${K}` : Leaves<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

/** Dotted path to any message, e.g. `cards.handover.title`. */
export type MessageKey = Leaves<Messages>;

export type MessageParams = Record<string, string | number | null | undefined>;

export const MESSAGES: Readonly<Record<Locale, Messages>> = { en, tet, pt, id };

export function getMessages(locale: Locale): Messages {
  return MESSAGES[locale] ?? MESSAGES[DEFAULT_LOCALE];
}

/** Flatten a nested dictionary into `{ 'a.b.c': 'text' }`. */
export function flattenMessages(messages: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof messages !== 'object' || messages === null) return out;
  for (const [key, value] of Object.entries(messages)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') out[path] = value;
    else Object.assign(out, flattenMessages(value, path));
  }
  return out;
}

const FLAT_CACHE = new Map<Locale, Record<string, string>>();

function getFlat(locale: Locale): Record<string, string> {
  let flat = FLAT_CACHE.get(locale);
  if (!flat) {
    flat = flattenMessages(getMessages(locale));
    FLAT_CACHE.set(locale, flat);
  }
  return flat;
}

/** Replace `{name}` placeholders. Unknown placeholders are left untouched so gaps are visible. */
export function interpolate(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined || value === null ? match : String(value);
  });
}

/**
 * Translate a key. Falls back to English, then to the key itself, so the UI never renders blanks.
 */
export function translate(
  locale: Locale,
  key: MessageKey | (string & {}),
  params?: MessageParams,
): string {
  const text = getFlat(locale)[key] ?? getFlat(DEFAULT_LOCALE)[key] ?? key;
  return interpolate(text, params);
}

export type Translator = (key: MessageKey | (string & {}), params?: MessageParams) => string;

export function createTranslator(locale: Locale): Translator {
  return (key, params) => translate(locale, key, params);
}

export type EnumGroup = keyof Messages['enums'];

/** Localised label for an enum value, e.g. `enumLabel('pt', 'cardStatus', 'ISSUED')` → "Entregue". */
export function enumLabel(locale: Locale, group: EnumGroup, value: string): string {
  return translate(locale, `enums.${group}.${value}`);
}

/** True when `key` exists in the English (source) dictionary. */
export function hasMessage(key: string): boolean {
  return key in getFlat(DEFAULT_LOCALE);
}
