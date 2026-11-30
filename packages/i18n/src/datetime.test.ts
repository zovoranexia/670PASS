import { describe, expect, it } from 'vitest';
import {
  addDaysToIsoDate,
  addYearsToIsoDate,
  daysUntilExpiry,
  diffIsoDates,
  endOfDay,
  endOfIsoDate,
  formatDate,
  formatDateTime,
  formatIsoDate,
  formatTime,
  getExpiryAlertBucket,
  getUtcOffsetMinutes,
  getZonedParts,
  isExpired,
  nextDailyRun,
  parseIsoDate,
  startOfDay,
  startOfIsoDate,
  toIsoDate,
  toZonedIsoString,
  zonedTimeToUtc,
} from './datetime';

// 2026-11-30 15:30:45 UTC  ==  2026-12-01 00:30:45 in Asia/Dili (UTC+9)
const instant = new Date('2026-11-30T15:30:45Z');

describe('Asia/Dili conversions', () => {
  it('is UTC+09:00 all year', () => {
    expect(getUtcOffsetMinutes(instant)).toBe(540);
    expect(getUtcOffsetMinutes(new Date('2026-06-15T00:00:00Z'))).toBe(540);
  });

  it('crosses the date line correctly between UTC and Dili', () => {
    expect(getZonedParts(instant)).toMatchObject({
      year: 2026,
      month: 12,
      day: 1,
      hour: 0,
      minute: 30,
      second: 45,
      weekday: 2,
    });
    expect(toIsoDate(instant)).toBe('2026-12-01');
    expect(toIsoDate(instant, 'UTC')).toBe('2026-11-30');
    expect(toZonedIsoString(instant)).toBe('2026-12-01T00:30:45+09:00');
  });

  it('converts wall-clock Dili time to UTC and back', () => {
    const utc = zonedTimeToUtc({ year: 2026, month: 12, day: 1, hour: 8, minute: 0 });
    expect(utc.toISOString()).toBe('2026-11-30T23:00:00.000Z');
    expect(formatTime(utc)).toBe('08:00');
  });

  it('handles another zone with DST for generic callers', () => {
    const summer = zonedTimeToUtc({ year: 2026, month: 7, day: 1, hour: 12 }, 'Europe/Lisbon');
    expect(summer.toISOString()).toBe('2026-07-01T11:00:00.000Z');
    const winter = zonedTimeToUtc({ year: 2026, month: 1, day: 1, hour: 12 }, 'Europe/Lisbon');
    expect(winter.toISOString()).toBe('2026-01-01T12:00:00.000Z');
  });

  it('computes start/end of the Dili day', () => {
    expect(startOfDay(instant).toISOString()).toBe('2026-11-30T15:00:00.000Z');
    expect(endOfDay(instant).toISOString()).toBe('2026-12-01T14:59:59.999Z');
  });
});

describe('calendar dates (expiry / issue dates)', () => {
  it('parses and validates YYYY-MM-DD', () => {
    expect(parseIsoDate('2028-02-29')).toEqual({ year: 2028, month: 2, day: 29 });
    expect(() => parseIsoDate('2027-02-29')).toThrow(RangeError);
    expect(() => parseIsoDate('29/02/2028')).toThrow(RangeError);
  });

  it('does simple calendar arithmetic', () => {
    expect(addDaysToIsoDate('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysToIsoDate('2026-03-01', -1)).toBe('2026-02-28');
    expect(diffIsoDates('2026-11-30', '2026-12-30')).toBe(30);
    expect(diffIsoDates('2026-12-30', '2026-11-30')).toBe(-30);
  });

  it('adds calendar years, rolling 29 February back in non-leap years', () => {
    expect(addYearsToIsoDate('2026-12-01', 3)).toBe('2029-12-01');
    expect(addYearsToIsoDate('2028-02-29', 1)).toBe('2029-02-28');
    expect(addYearsToIsoDate('2028-02-29', 4)).toBe('2032-02-29');
    expect(addYearsToIsoDate('2026-05-31', -1)).toBe('2025-05-31');
  });

  it('counts days until expiry using the Dili calendar day, not UTC', () => {
    // 2026-11-30T15:30Z is already 2026-12-01 in Dili.
    expect(daysUntilExpiry('2026-12-31', instant)).toBe(30);
    expect(daysUntilExpiry('2026-12-01', instant)).toBe(0);
    expect(daysUntilExpiry('2026-11-30', instant)).toBe(-1);
  });

  it('treats a card as valid through the end of its expiry date in Dili', () => {
    const lastValidMoment = endOfIsoDate('2026-12-31');
    expect(lastValidMoment.toISOString()).toBe('2026-12-31T14:59:59.999Z');
    expect(isExpired('2026-12-31', new Date('2026-12-31T14:59:59Z'))).toBe(false);
    expect(isExpired('2026-12-31', new Date('2026-12-31T15:00:00Z'))).toBe(true);
    expect(startOfIsoDate('2026-12-31').toISOString()).toBe('2026-12-30T15:00:00.000Z');
  });

  it('buckets expiry alerts into 30 / 7 / 1 days', () => {
    expect(getExpiryAlertBucket(45)).toBeNull();
    expect(getExpiryAlertBucket(30)).toBe(30);
    expect(getExpiryAlertBucket(8)).toBe(30);
    expect(getExpiryAlertBucket(7)).toBe(7);
    expect(getExpiryAlertBucket(2)).toBe(7);
    expect(getExpiryAlertBucket(1)).toBe(1);
    expect(getExpiryAlertBucket(0)).toBe(1);
    expect(getExpiryAlertBucket(-1)).toBeNull();
  });

  it('schedules the 02:00 backup and 08:00 alert jobs in Dili time', () => {
    // 2026-11-30 17:00 UTC = 02:00 Dili on 12-01 exactly → strictly after → next day
    const justAfterBackup = new Date('2026-11-30T17:00:00Z');
    expect(nextDailyRun({ hour: 2, minute: 0 }, justAfterBackup).toISOString()).toBe(
      '2026-12-01T17:00:00.000Z',
    );
    // 2026-11-30 10:00 UTC = 19:00 Dili → next 08:00 Dili is 12-01 08:00 = 11-30 23:00 UTC
    expect(
      nextDailyRun({ hour: 8, minute: 0 }, new Date('2026-11-30T10:00:00Z')).toISOString(),
    ).toBe('2026-11-30T23:00:00.000Z');
  });
});

describe('localised date/time display', () => {
  it('formats the same instant in all four languages (Dili time)', () => {
    expect(formatDate(instant, 'en', { style: 'long' })).toBe('1 December 2026');
    expect(formatDate(instant, 'tet', { style: 'long' })).toBe('1 Dezembru 2026');
    expect(formatDate(instant, 'pt', { style: 'long' })).toBe('1 de dezembro de 2026');
    expect(formatDate(instant, 'id', { style: 'long' })).toBe('1 Desember 2026');
  });

  it('supports short, medium and full styles', () => {
    expect(formatDate(instant, 'en', { style: 'short' })).toBe('01/12/2026');
    expect(formatDate(instant, 'en')).toBe('1 Dec 2026');
    expect(formatDate(instant, 'pt', { style: 'full' })).toBe('terça-feira, 1 de dezembro de 2026');
    expect(formatDate(instant, 'tet', { style: 'full' })).toBe('Tersa, 1 Dezembru 2026');
    expect(formatDate(instant, 'id', { style: 'full' })).toBe('Selasa, 1 Desember 2026');
  });

  it('formats calendar dates without timezone shifting', () => {
    expect(formatIsoDate('2026-12-31', 'en', 'long')).toBe('31 December 2026');
    expect(formatIsoDate('2026-12-31', 'tet', 'medium')).toBe('31 Dez 2026');
    expect(formatIsoDate('2026-12-31', 'id', 'full')).toBe('Kamis, 31 Desember 2026');
  });

  it('formats date-time with an explicit UTC offset for audit/backup displays', () => {
    expect(formatDateTime(instant, 'en')).toBe('1 Dec 2026, 00:30');
    expect(formatDateTime(instant, 'en', { withSeconds: true, withZone: true })).toBe(
      '1 Dec 2026, 00:30:45 (UTC+09:00)',
    );
    expect(formatDateTime(instant, 'pt', { style: 'short' })).toBe('01/12/2026, 00:30');
    expect(formatDateTime(instant, 'en', { timeZone: 'UTC' })).toBe('30 Nov 2026, 15:30');
  });

  it('rejects invalid input instead of printing "Invalid Date"', () => {
    expect(() => formatDate('not a date', 'en')).toThrow(RangeError);
  });
});
