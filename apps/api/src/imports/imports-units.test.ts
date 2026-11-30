import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { getMessages } from '@670pass/i18n';
import {
  IMPORT_COLUMNS,
  normalizeDate,
  normalizeKey,
  resolveCategory,
  resolveColumn,
  resolveStatus,
  templateGuide,
} from './import-columns.js';
import { parseSpreadsheet } from './spreadsheet.js';

describe('import column aliases', () => {
  it('resolves canonical keys and the labels of ALL four languages', () => {
    for (const locale of ['en', 'tet', 'pt', 'id'] as const) {
      const f = getMessages(locale).persons.fields;
      expect(resolveColumn(f.employeeOrMemberNo), locale).toBe('employeeOrMemberNo');
      expect(resolveColumn(f.fullName), locale).toBe('fullName');
      expect(resolveColumn(f.department), locale).toBe('departmentCode');
      expect(resolveColumn(f.contractEndDate), locale).toBe('contractEndDate');
      expect(resolveColumn(f.bloodType), locale).toBe('bloodType');
    }
    for (const c of IMPORT_COLUMNS) expect(resolveColumn(c)).toBe(c);
    expect(resolveColumn('  Employee_No ')).toBe('employeeOrMemberNo');
    expect(resolveColumn('unknown column')).toBeNull();
  });

  it('ignores case, accents, spaces and punctuation', () => {
    expect(normalizeKey('Nº Funcionário / Membro')).toBe(normalizeKey('nº funcionario membro'));
    expect(normalizeKey('Juñu')).toBe('junu');
  });

  it('resolves category and status from codes and from any language label', () => {
    expect(resolveCategory('PERMANENT_STAFF')).toBe('PERMANENT_STAFF');
    expect(resolveCategory('Funcionário permanente')).toBe('PERMANENT_STAFF');
    expect(resolveCategory('Pegawai tetap')).toBe('PERMANENT_STAFF');
    expect(resolveCategory('membru')).toBe('MEMBER');
    expect(resolveCategory('astronaut')).toBeNull();
    expect(resolveStatus('Aposentado')).toBe('RETIRED');
    expect(resolveStatus('Suspende ona')).toBe('SUSPENDED');
    expect(resolveStatus('ativo')).toBe('ACTIVE');
  });

  it('parses ISO and day-first dates and rejects impossible ones', () => {
    expect(normalizeDate('2026-03-05')).toBe('2026-03-05');
    expect(normalizeDate('5/3/2026')).toBe('2026-03-05');
    expect(normalizeDate('05.03.2026')).toBe('2026-03-05');
    expect(normalizeDate('2026-03-05T00:00:00Z')).toBe('2026-03-05');
    expect(normalizeDate('31/02/2026')).toBeNull();
    expect(normalizeDate('13/13/2026')).toBeNull();
    expect(normalizeDate('tomorrow')).toBeNull();
    expect(normalizeDate('')).toBeNull();
  });

  it('builds a localised guide marking the required columns', () => {
    const guide = templateGuide('pt');
    expect(guide).toHaveLength(IMPORT_COLUMNS.length);
    expect(guide.find((g) => g.column === 'fullName')).toMatchObject({
      label: 'Nome completo',
      required: true,
    });
    expect(guide.find((g) => g.column === 'email')?.required).toBe(false);
  });
});

describe('spreadsheet parsing', () => {
  it('reads comma CSV with BOM and quoted values', async () => {
    const csv = '﻿employeeOrMemberNo,fullName\r\nE1,"Silva, Maria"\r\nE2,João\r\n';
    const sheet = await parseSpreadsheet({ buffer: Buffer.from(csv) });
    expect(sheet.headers).toEqual(['employeeOrMemberNo', 'fullName']);
    expect(sheet.rows).toEqual([
      { line: 2, cells: ['E1', 'Silva, Maria'] },
      { line: 3, cells: ['E2', 'João'] },
    ]);
  });

  it('auto-detects the semicolon delimiter Excel writes in Portuguese / Indonesian locales', async () => {
    const sheet = await parseSpreadsheet({ buffer: Buffer.from('Nome;Departamento\nAna;FIN\n') });
    expect(sheet.headers).toEqual(['Nome', 'Departamento']);
    expect(sheet.rows[0]?.cells).toEqual(['Ana', 'FIN']);
  });

  it('reads the "Data" sheet of an .xlsx workbook, formulas, dates and rich text included', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Guide').addRow(['ignore me']);
    const data = wb.addWorksheet('Data');
    data.addRow(['employeeOrMemberNo', 'fullName', 'joinDate']);
    data.addRow([
      'E9',
      { richText: [{ text: 'Rita ' }, { text: 'Gomes' }] },
      new Date('2026-04-02T00:00:00Z'),
    ]);
    data.addRow([{ formula: '"E"&10', result: 'E10' }, 'Paulo', '']);
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    const sheet = await parseSpreadsheet({ buffer });
    expect(sheet.headers).toEqual(['employeeOrMemberNo', 'fullName', 'joinDate']);
    expect(sheet.rows.map((r) => r.cells)).toEqual([
      ['E9', 'Rita Gomes', '2026-04-02'],
      ['E10', 'Paulo', ''],
    ]);
  });

  it('rejects empty and corrupt files with a localisable error', async () => {
    await expect(parseSpreadsheet({ buffer: Buffer.alloc(0) })).rejects.toMatchObject({
      code: 'IMPORT_FILE_INVALID',
    });
    await expect(
      parseSpreadsheet({ buffer: Buffer.from('PK\u0003\u0004 not really a zip') }),
    ).rejects.toMatchObject({ code: 'IMPORT_FILE_INVALID' });
  });

  it('strips control characters and caps cell length', async () => {
    const sheet = await parseSpreadsheet({
      buffer: Buffer.from(`a\n"x\u0000y${'z'.repeat(5000)}"\n`),
    });
    expect(sheet.rows[0]!.cells[0]).not.toContain('\u0000');
    expect(sheet.rows[0]!.cells[0]!.length).toBe(2000);
  });
});
