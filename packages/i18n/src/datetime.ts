import { DEFAULT_TIMEZONE } from '@670pass/shared';
import { DEFAULT_LOCALE, type Locale } from './locales';

/**
 * Date/time helpers. All instants are stored as UTC (`TIMESTAMPTZ`) and *displayed* in
 * `Asia/Dili` (UTC+09:00, no DST) unless another zone is passed. Formatting is hand-built from
 * `Intl` numeric parts plus our own month/weekday tables, so output is identical on every
 * runtime — including Tetum, which has no ICU locale data.
 */

export interface ZonedParts {
  year: number;
  /** 1–12 */
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
}

const partsFormatters = new Map<string, Intl.DateTimeFormat>();

function getPartsFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = partsFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      weekday: 'short',
    });
    partsFormatters.set(timeZone, formatter);
  }
  return formatter;
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function toDate(value: Date | string | number): Date {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new RangeError(`Invalid date: ${String(value)}`);
  return date;
}

export function getZonedParts(
  value: Date | string | number,
  timeZone: string = DEFAULT_TIMEZONE,
): ZonedParts {
  const map: Record<string, string> = {};
  for (const part of getPartsFormatter(timeZone).formatToParts(toDate(value))) {
    map[part.type] = part.value;
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour) % 24,
    minute: Number(map.minute),
    second: Number(map.second),
    weekday: WEEKDAY_INDEX[map.weekday ?? ''] ?? 0,
  };
}

/** Offset of `timeZone` from UTC at the given instant, in minutes (Asia/Dili → 540). */
export function getUtcOffsetMinutes(
  value: Date | string | number,
  timeZone: string = DEFAULT_TIMEZONE,
): number {
  const date = toDate(value);
  const p = getZonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const truncated = Math.floor(date.getTime() / 1000) * 1000;
  return Math.round((asUtc - truncated) / 60000);
}

/** "+09:00" style offset. */
export function formatOffset(minutes: number, separator = ':'): string {
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  return `${sign}${pad(Math.floor(abs / 60))}${separator}${pad(abs % 60)}`;
}

/** Convert wall-clock time in `timeZone` to the corresponding UTC instant. */
export function zonedTimeToUtc(
  wall: {
    year: number;
    month: number;
    day: number;
    hour?: number;
    minute?: number;
    second?: number;
    ms?: number;
  },
  timeZone: string = DEFAULT_TIMEZONE,
): Date {
  const guess = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour ?? 0,
    wall.minute ?? 0,
    wall.second ?? 0,
    wall.ms ?? 0,
  );
  // Two passes converge across DST boundaries (a no-op for Asia/Dili).
  let result = guess - getUtcOffsetMinutes(guess, timeZone) * 60000;
  result = guess - getUtcOffsetMinutes(result, timeZone) * 60000;
  return new Date(result);
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseIsoDate(isoDate: string): { year: number; month: number; day: number } {
  const match = ISO_DATE.exec(isoDate);
  if (!match) throw new RangeError(`Expected YYYY-MM-DD, got: ${isoDate}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new RangeError(`Invalid calendar date: ${isoDate}`);
  }
  return { year, month, day };
}

/** `YYYY-MM-DD` (a calendar date, e.g. a card expiry) → the instant its day starts in the zone. */
export function startOfIsoDate(isoDate: string, timeZone: string = DEFAULT_TIMEZONE): Date {
  return zonedTimeToUtc(parseIsoDate(isoDate), timeZone);
}

/** Last millisecond of the calendar day. A card is valid *through* its expiry date. */
export function endOfIsoDate(isoDate: string, timeZone: string = DEFAULT_TIMEZONE): Date {
  const { year, month, day } = parseIsoDate(isoDate);
  return zonedTimeToUtc({ year, month, day, hour: 23, minute: 59, second: 59, ms: 999 }, timeZone);
}

/** The calendar date (`YYYY-MM-DD`) of an instant in the zone. */
export function toIsoDate(
  value: Date | string | number,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  const p = getZonedParts(value, timeZone);
  return `${String(p.year).padStart(4, '0')}-${pad(p.month)}-${pad(p.day)}`;
}

export function todayIsoDate(now: Date = new Date(), timeZone: string = DEFAULT_TIMEZONE): string {
  return toIsoDate(now, timeZone);
}

export function startOfDay(
  value: Date | string | number,
  timeZone: string = DEFAULT_TIMEZONE,
): Date {
  return startOfIsoDate(toIsoDate(value, timeZone), timeZone);
}

export function endOfDay(value: Date | string | number, timeZone: string = DEFAULT_TIMEZONE): Date {
  return endOfIsoDate(toIsoDate(value, timeZone), timeZone);
}

/** Add calendar days to a `YYYY-MM-DD` date (pure calendar arithmetic, zone independent). */
export function addDaysToIsoDate(isoDate: string, days: number): string {
  const { year, month, day } = parseIsoDate(isoDate);
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return `${String(d.getUTCFullYear()).padStart(4, '0')}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Add calendar years to a `YYYY-MM-DD` date; 29 February rolls back to 28 February in non-leap years. */
export function addYearsToIsoDate(isoDate: string, years: number): string {
  const { year, month, day } = parseIsoDate(isoDate);
  const target = year + years;
  const lastDay = new Date(Date.UTC(target, month, 0)).getUTCDate();
  return `${String(target).padStart(4, '0')}-${pad(month)}-${pad(Math.min(day, lastDay))}`;
}

/** Whole calendar days from `fromIso` to `toIso` (negative when `toIso` is earlier). */
export function diffIsoDates(fromIso: string, toIso: string): number {
  const a = parseIsoDate(fromIso);
  const b = parseIsoDate(toIso);
  return Math.round(
    (Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / 86400000,
  );
}

/** Calendar days left until the expiry date (0 = expires today, negative = already expired). */
export function daysUntilExpiry(
  expiryIsoDate: string,
  now: Date = new Date(),
  timeZone: string = DEFAULT_TIMEZONE,
): number {
  return diffIsoDates(todayIsoDate(now, timeZone), expiryIsoDate);
}

/** A card is valid through the end of its expiry date. */
export function isExpired(
  expiryIsoDate: string,
  now: Date = new Date(),
  timeZone: string = DEFAULT_TIMEZONE,
): boolean {
  return now.getTime() > endOfIsoDate(expiryIsoDate, timeZone).getTime();
}

/** Alert thresholds used by the daily 08:00 expiry job. */
export const EXPIRY_ALERT_DAYS = [30, 7, 1] as const;
export type ExpiryAlertBucket = (typeof EXPIRY_ALERT_DAYS)[number];

/** Smallest alert bucket covering `daysLeft` (0–30), or null when outside the alert window. */
export function getExpiryAlertBucket(daysLeft: number): ExpiryAlertBucket | null {
  if (!Number.isFinite(daysLeft) || daysLeft < 0 || daysLeft > 30) return null;
  if (daysLeft <= 1) return 1;
  if (daysLeft <= 7) return 7;
  return 30;
}

/** Next wall-clock occurrence of `hh:mm` in the zone strictly after `now` (for 02:00 backup / 08:00 alerts). */
export function nextDailyRun(
  time: { hour: number; minute: number },
  now: Date = new Date(),
  timeZone: string = DEFAULT_TIMEZONE,
): Date {
  const today = toIsoDate(now, timeZone);
  const at = (iso: string) => {
    const { year, month, day } = parseIsoDate(iso);
    return zonedTimeToUtc({ year, month, day, hour: time.hour, minute: time.minute }, timeZone);
  };
  const candidate = at(today);
  return candidate.getTime() > now.getTime() ? candidate : at(addDaysToIsoDate(today, 1));
}

/** ISO-8601 with explicit offset, e.g. `2026-11-30T14:05:09+09:00` (logs, API payload display). */
export function toZonedIsoString(
  value: Date | string | number,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  const date = toDate(value);
  const p = getZonedParts(date, timeZone);
  const offset = formatOffset(getUtcOffsetMinutes(date, timeZone));
  return `${String(p.year).padStart(4, '0')}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}${offset}`;
}

// ---------------------------------------------------------------------------------------------
// Localised display
// ---------------------------------------------------------------------------------------------

interface CalendarNames {
  monthsLong: readonly string[];
  monthsShort: readonly string[];
  weekdaysLong: readonly string[];
  weekdaysShort: readonly string[];
}

const CALENDAR: Readonly<Record<Locale, CalendarNames>> = {
  en: {
    monthsLong: [
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December',
    ],
    monthsShort: [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ],
    weekdaysLong: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
    weekdaysShort: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  },
  tet: {
    monthsLong: [
      'Janeiru',
      'Fevereiru',
      'Marsu',
      'Abril',
      'Maiu',
      'Juñu',
      'Jullu',
      'Agostu',
      'Setembru',
      'Outubru',
      'Novembru',
      'Dezembru',
    ],
    monthsShort: [
      'Jan',
      'Fev',
      'Mar',
      'Abr',
      'Mai',
      'Jun',
      'Jul',
      'Ago',
      'Set',
      'Out',
      'Nov',
      'Dez',
    ],
    weekdaysLong: ['Domingu', 'Segunda', 'Tersa', 'Kuarta', 'Kinta', 'Sexta', 'Sábadu'],
    weekdaysShort: ['Dom', 'Seg', 'Ter', 'Kua', 'Kin', 'Sex', 'Sáb'],
  },
  pt: {
    monthsLong: [
      'janeiro',
      'fevereiro',
      'março',
      'abril',
      'maio',
      'junho',
      'julho',
      'agosto',
      'setembro',
      'outubro',
      'novembro',
      'dezembro',
    ],
    monthsShort: [
      'jan',
      'fev',
      'mar',
      'abr',
      'mai',
      'jun',
      'jul',
      'ago',
      'set',
      'out',
      'nov',
      'dez',
    ],
    weekdaysLong: [
      'domingo',
      'segunda-feira',
      'terça-feira',
      'quarta-feira',
      'quinta-feira',
      'sexta-feira',
      'sábado',
    ],
    weekdaysShort: ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'],
  },
  id: {
    monthsLong: [
      'Januari',
      'Februari',
      'Maret',
      'April',
      'Mei',
      'Juni',
      'Juli',
      'Agustus',
      'September',
      'Oktober',
      'November',
      'Desember',
    ],
    monthsShort: [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'Mei',
      'Jun',
      'Jul',
      'Agu',
      'Sep',
      'Okt',
      'Nov',
      'Des',
    ],
    weekdaysLong: ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'],
    weekdaysShort: ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'],
  },
};

export function getMonthName(
  locale: Locale,
  month: number,
  style: 'long' | 'short' = 'long',
): string {
  const names = CALENDAR[locale] ?? CALENDAR[DEFAULT_LOCALE];
  return (style === 'long' ? names.monthsLong : names.monthsShort)[month - 1] ?? '';
}

export function getWeekdayName(
  locale: Locale,
  weekday: number,
  style: 'long' | 'short' = 'long',
): string {
  const names = CALENDAR[locale] ?? CALENDAR[DEFAULT_LOCALE];
  return (style === 'long' ? names.weekdaysLong : names.weekdaysShort)[weekday] ?? '';
}

export type DateStyle = 'short' | 'medium' | 'long' | 'full';

export interface DateFormatOptions {
  style?: DateStyle;
  timeZone?: string;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function composeDate(
  locale: Locale,
  parts: { year: number; month: number; day: number; weekday?: number },
  style: DateStyle,
): string {
  const { year, month, day } = parts;
  switch (style) {
    case 'short':
      return `${pad(day)}/${pad(month)}/${year}`;
    case 'medium':
      return `${day} ${getMonthName(locale, month, 'short')} ${year}`;
    case 'long':
      return locale === 'pt'
        ? `${day} de ${getMonthName(locale, month)} de ${year}`
        : `${day} ${getMonthName(locale, month)} ${year}`;
    case 'full': {
      const weekday = getWeekdayName(locale, parts.weekday ?? 0);
      const body =
        locale === 'pt'
          ? `${day} de ${getMonthName(locale, month)} de ${year}`
          : `${day} ${getMonthName(locale, month)} ${year}`;
      return `${weekday}, ${body}`;
    }
  }
}

/** Format an instant as a date in the zone (default Asia/Dili). */
export function formatDate(
  value: Date | string | number,
  locale: Locale = DEFAULT_LOCALE,
  options: DateFormatOptions = {},
): string {
  const p = getZonedParts(value, options.timeZone ?? DEFAULT_TIMEZONE);
  return composeDate(locale, p, options.style ?? 'medium');
}

/** Format a calendar date (`YYYY-MM-DD`, e.g. expiry date) with no timezone conversion. */
export function formatIsoDate(
  isoDate: string,
  locale: Locale = DEFAULT_LOCALE,
  style: DateStyle = 'medium',
): string {
  const { year, month, day } = parseIsoDate(isoDate);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return composeDate(locale, { year, month, day, weekday }, style);
}

/** 24-hour clock time in the zone. */
export function formatTime(
  value: Date | string | number,
  options: { timeZone?: string; withSeconds?: boolean } = {},
): string {
  const p = getZonedParts(value, options.timeZone ?? DEFAULT_TIMEZONE);
  const base = `${pad(p.hour)}:${pad(p.minute)}`;
  return options.withSeconds ? `${base}:${pad(p.second)}` : base;
}

export interface DateTimeFormatOptions extends DateFormatOptions {
  withSeconds?: boolean;
  /** Append the zone offset, e.g. "UTC+09:00". Recommended for audit logs and backup timestamps. */
  withZone?: boolean;
}

/** Date and time in the zone, e.g. `30 Nov 2026, 14:05 (UTC+09:00)`. */
export function formatDateTime(
  value: Date | string | number,
  locale: Locale = DEFAULT_LOCALE,
  options: DateTimeFormatOptions = {},
): string {
  const timeZone = options.timeZone ?? DEFAULT_TIMEZONE;
  const date = toDate(value);
  const text = `${formatDate(date, locale, { style: options.style ?? 'medium', timeZone })}, ${formatTime(
    date,
    {
      timeZone,
      withSeconds: options.withSeconds,
    },
  )}`;
  return options.withZone
    ? `${text} (UTC${formatOffset(getUtcOffsetMinutes(date, timeZone))})`
    : text;
}
