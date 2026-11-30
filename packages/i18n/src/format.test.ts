import { describe, expect, it } from 'vitest';
import { formatCurrency, formatFileSize, formatNumber, formatPercent } from './format';

// Intl output uses non-breaking / narrow spaces in some locales; normalise before comparing.
const norm = (s: string) => s.replace(/\s/g, ' ');

describe('number formatting', () => {
  it('uses the right separators per language', () => {
    expect(formatNumber(1234567.5, 'en', { minimumFractionDigits: 1 })).toBe('1,234,567.5');
    expect(formatNumber(1234567.5, 'tet', { minimumFractionDigits: 1 })).toBe('1,234,567.5');
    expect(norm(formatNumber(1234567.5, 'pt', { minimumFractionDigits: 1 }))).toBe('1 234 567,5');
    expect(formatNumber(1234567.5, 'id', { minimumFractionDigits: 1 })).toBe('1.234.567,5');
  });

  it('formats USD amounts', () => {
    expect(formatCurrency(1234.5, 'en')).toBe('$1,234.50');
    expect(formatCurrency(1234.5, 'tet')).toBe('$1,234.50');
    expect(norm(formatCurrency(1234.5, 'pt'))).toContain('1234,50');
    expect(formatCurrency(1234.5, 'id')).toContain('1.234,50');
  });

  it('formats percentages and file sizes', () => {
    expect(formatPercent(0.256, 'en', 1)).toBe('25.6%');
    expect(formatFileSize(0, 'en')).toBe('0 B');
    expect(formatFileSize(1536, 'en')).toBe('1.50 KB');
    expect(formatFileSize(52_428_800, 'en')).toBe('50.0 MB');
    expect(formatFileSize(5 * 1024 ** 3, 'id')).toBe('5,00 GB');
    expect(formatFileSize(-1, 'en')).toBe('—');
  });
});
