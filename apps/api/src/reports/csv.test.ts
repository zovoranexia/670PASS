import { describe, expect, it } from 'vitest';
import { csvEscape, toCsv } from './csv.js';

describe('CSV writer', () => {
  it('quotes commas, quotes and newlines and writes UTF-8 BOM + CRLF', () => {
    const csv = toCsv(
      ['a', 'b'],
      [
        ['x,y', 'say "hi"'],
        ['multi\nline', 'Ñandú — Juñu'],
      ],
    );
    expect(csv.startsWith('﻿')).toBe(true);
    expect(csv).toBe('﻿a,b\r\n"x,y","say ""hi"""\r\n"multi\nline",Ñandú — Juñu\r\n');
  });

  it('neutralises spreadsheet formula injection', () => {
    for (const evil of [
      '=HYPERLINK("http://evil","x")',
      '+1+1',
      '-2+3',
      '@SUM(A1)',
      '\tcmd',
      '\rcmd',
    ]) {
      expect(csvEscape(evil).replace(/^"/, '').startsWith("'")).toBe(true);
    }
    expect(csvEscape('plain')).toBe('plain');
    expect(csvEscape(-5)).toBe('-5'); // real numbers are untouched
    expect(csvEscape(null)).toBe('');
    expect(csvEscape(true)).toBe('true');
  });
});
