import { parse } from 'csv-parse/sync';
import ExcelJS from 'exceljs';
import { AppException } from '../common/errors/app-exception.js';

export const MAX_IMPORT_ROWS = 20_000;
const MAX_COLUMNS = 60;
const MAX_CELL_LENGTH = 2_000;

export interface ParsedSpreadsheet {
  headers: string[];
  /** 1-based spreadsheet line of each row (header is line 1) */
  rows: Array<{ line: number; cells: string[] }>;
}

const bad = () => AppException.unprocessable('IMPORT_FILE_INVALID', 'errors.importFileInvalid');
const tooMany = () =>
  AppException.unprocessable('IMPORT_TOO_MANY_ROWS', 'errors.importTooManyRows', {
    max: MAX_IMPORT_ROWS,
  });

const isXlsx = (buf: Buffer) => buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b; // "PK" zip container

/** Excel in pt/id locales saves ';' separated CSV; detect the delimiter from the header line. */
function detectDelimiter(text: string): string {
  const header = text.split(/\r?\n/, 1)[0] ?? '';
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const ch of header) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch in counts) counts[ch as keyof typeof counts]++;
  }
  return (Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] as string) || ',';
}

const clean = (value: string) =>
  value.replaceAll(String.fromCharCode(0), '').trim().slice(0, MAX_CELL_LENGTH);

function parseCsv(buffer: Buffer): ParsedSpreadsheet {
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
  let records: string[][];
  try {
    records = parse(text, {
      delimiter: detectDelimiter(text),
      relax_column_count: true,
      skip_empty_lines: true,
      bom: true,
    }) as string[][];
  } catch {
    throw bad();
  }
  const [header, ...body] = records;
  if (!header || header.length > MAX_COLUMNS) throw bad();
  if (body.length > MAX_IMPORT_ROWS) throw tooMany();
  return {
    headers: header.map(clean),
    rows: body.map((cells, i) => ({
      line: i + 2,
      cells: header.map((_, c) => clean(cells[c] ?? '')),
    })),
  };
}

function cellToString(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    if ('result' in value)
      return cellToString((value as ExcelJS.CellFormulaValue).result as ExcelJS.CellValue);
    if ('richText' in value)
      return (value as ExcelJS.CellRichTextValue).richText.map((t) => t.text).join('');
    if ('text' in value) return String((value as ExcelJS.CellHyperlinkValue).text);
    return '';
  }
  return String(value);
}

async function parseXlsx(buffer: Buffer): Promise<ParsedSpreadsheet> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw bad();
  }
  // The template keeps the data on a sheet called "Data"; fall back to the first sheet.
  const sheet = workbook.getWorksheet('Data') ?? workbook.worksheets[0];
  if (!sheet || sheet.columnCount > MAX_COLUMNS) throw bad();
  if (sheet.rowCount - 1 > MAX_IMPORT_ROWS) throw tooMany();

  const columns = sheet.columnCount;
  const headers = Array.from({ length: columns }, (_, c) =>
    clean(cellToString(sheet.getRow(1).getCell(c + 1).value)),
  );
  const rows: ParsedSpreadsheet['rows'] = [];
  sheet.eachRow({ includeEmpty: false }, (row, line) => {
    if (line === 1) return;
    const cells = Array.from({ length: columns }, (_, c) =>
      clean(cellToString(row.getCell(c + 1).value)),
    );
    if (cells.some((c) => c !== '')) rows.push({ line, cells });
  });
  return { headers, rows };
}

export async function parseSpreadsheet(file: { buffer: Buffer }): Promise<ParsedSpreadsheet> {
  if (file.buffer.length === 0) throw bad();
  return isXlsx(file.buffer) ? parseXlsx(file.buffer) : parseCsv(file.buffer);
}
