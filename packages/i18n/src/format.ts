import { DEFAULT_CURRENCY } from '@670pass/shared';
import { LOCALE_META, type Locale } from './locales';

/*
 * Number conventions per language:
 *   en  → 1,234.50     pt → 1234,50 (pt-PT grouping)     id → 1.234,50
 *   tet → follows Timor-Leste practice (US dollar economy, decimal point), i.e. the en-US pattern,
 *         because ICU ships no Tetum data.
 */

export function formatNumber(
  value: number,
  locale: Locale,
  options: Intl.NumberFormatOptions = {},
): string {
  return new Intl.NumberFormat(LOCALE_META[locale].intlLocale, options).format(value);
}

/** Currency amount; the system currency is USD ($). */
export function formatCurrency(
  value: number,
  locale: Locale,
  currency: string = DEFAULT_CURRENCY,
): string {
  return new Intl.NumberFormat(LOCALE_META[locale].intlLocale, {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
  }).format(value);
}

export function formatPercent(fraction: number, locale: Locale, fractionDigits = 0): string {
  return formatNumber(fraction, locale, {
    style: 'percent',
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });
}

const SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/** Human file size (1024-based), used by the Backup Health widget. */
export function formatFileSize(bytes: number, locale: Locale): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  const digits = unit === 0 ? 0 : value < 10 ? 2 : value < 100 ? 1 : 0;
  return `${formatNumber(value, locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${SIZE_UNITS[unit]}`;
}
