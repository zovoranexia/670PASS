/**
 * Minimal RFC 4180 writer for report exports.
 *  - UTF-8 BOM so Excel opens Tetum / Portuguese / Indonesian text correctly
 *  - CRLF line endings
 *  - CSV-injection guard: cells starting with = + - @ (or tab/CR) are prefixed with an apostrophe
 *    so a malicious name like `=HYPERLINK(...)` cannot execute when opened in a spreadsheet
 */
const BOM = '﻿';

export type CsvCell = string | number | boolean | null | undefined;

export function csvEscape(value: CsvCell): string {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'string' ? value : String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(headers: string[], rows: CsvCell[][]): string {
  const lines = [headers, ...rows].map((row) => row.map(csvEscape).join(','));
  return `${BOM}${lines.join('\r\n')}\r\n`;
}
