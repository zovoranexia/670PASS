import { LOCALES, getMessages, type Locale } from '@670pass/i18n';
import { PERSON_CATEGORY_VALUES, PERSON_STATUS_VALUES } from '@670pass/shared';

/** Canonical import columns (row 1 of the downloadable template). */
export const IMPORT_COLUMNS = [
  'externalId',
  'employeeOrMemberNo',
  'fullName',
  'titleOrRank',
  'departmentCode',
  'category',
  'email',
  'phone',
  'nationalIdNo',
  'bloodType',
  'emergencyContact',
  'joinDate',
  'contractEndDate',
  'status',
] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];

/** Label key of each column in the dictionaries (`persons.fields.*`). */
const LABEL_KEY: Record<ImportColumn, string> = {
  externalId: 'externalId',
  employeeOrMemberNo: 'employeeOrMemberNo',
  fullName: 'fullName',
  titleOrRank: 'titleOrRank',
  departmentCode: 'department',
  category: 'category',
  email: 'email',
  phone: 'phone',
  nationalIdNo: 'nationalIdNo',
  bloodType: 'bloodType',
  emergencyContact: 'emergencyContact',
  joinDate: 'joinDate',
  contractEndDate: 'contractEndDate',
  status: 'status',
};

export const REQUIRED_COLUMNS: readonly ImportColumn[] = [
  'employeeOrMemberNo',
  'fullName',
  'departmentCode',
  'category',
];

/** Case-, accent-, space- and punctuation-insensitive comparison key. */
export const normalizeKey = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Header aliases: the canonical key plus its label in EVERY supported language, so a spreadsheet
 * saved from the Tetum, Portuguese or Indonesian template (or typed by hand) imports unchanged.
 */
function buildHeaderAliases(): Map<string, ImportColumn> {
  const aliases = new Map<string, ImportColumn>();
  for (const column of IMPORT_COLUMNS) {
    aliases.set(normalizeKey(column), column);
    for (const locale of LOCALES) {
      const fields = getMessages(locale).persons.fields as Record<string, string>;
      const label = fields[LABEL_KEY[column]];
      if (label) aliases.set(normalizeKey(label), column);
    }
  }
  // common spreadsheet spellings
  for (const [alias, column] of [
    ['employeeno', 'employeeOrMemberNo'],
    ['memberno', 'employeeOrMemberNo'],
    ['staffno', 'employeeOrMemberNo'],
    ['name', 'fullName'],
    ['department', 'departmentCode'],
    ['departmentcode', 'departmentCode'],
    ['mobile', 'phone'],
  ] as const) {
    aliases.set(alias, column);
  }
  return aliases;
}

const HEADER_ALIASES = buildHeaderAliases();

export function resolveColumn(header: string): ImportColumn | null {
  return HEADER_ALIASES.get(normalizeKey(header)) ?? null;
}

function buildEnumAliases<T extends string>(
  values: readonly T[],
  group: 'personCategory' | 'personStatus',
): Map<string, T> {
  const map = new Map<string, T>();
  for (const value of values) {
    map.set(normalizeKey(value), value);
    for (const locale of LOCALES) {
      const label = (getMessages(locale).enums[group] as Record<string, string>)[value];
      if (label) map.set(normalizeKey(label), value);
    }
  }
  return map;
}

const CATEGORY_ALIASES = buildEnumAliases(PERSON_CATEGORY_VALUES, 'personCategory');
const STATUS_ALIASES = buildEnumAliases(PERSON_STATUS_VALUES, 'personStatus');

export const resolveCategory = (v: string) => CATEGORY_ALIASES.get(normalizeKey(v)) ?? null;
export const resolveStatus = (v: string) => STATUS_ALIASES.get(normalizeKey(v)) ?? null;

/** `2026-12-31`, `31/12/2026`, `31-12-2026` or `31.12.2026` → `2026-12-31` (day first, as used in all four locales). */
export function normalizeDate(value: string): string | null {
  const text = value.trim();
  if (!text) return null;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(text);
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text);
  const [y, m, d] = iso ? [iso[1], iso[2], iso[3]] : dmy ? [dmy[3], dmy[2], dmy[1]] : [];
  if (!y || !m || !d) return null;
  const out = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const probe = new Date(`${out}T00:00:00Z`);
  return Number.isNaN(probe.getTime()) || probe.toISOString().slice(0, 10) !== out ? null : out;
}

export interface TemplateGuideRow {
  column: ImportColumn;
  label: string;
  required: boolean;
  allowed: string;
  example: string;
}

export const EXAMPLE_ROW: Record<ImportColumn, string> = {
  externalId: 'HR-1001',
  employeeOrMemberNo: 'EMP-0001',
  fullName: 'Maria da Silva',
  titleOrRank: 'Officer',
  departmentCode: 'FIN',
  category: 'PERMANENT_STAFF',
  email: 'maria.silva@example.org',
  phone: '+67077000000',
  nationalIdNo: '',
  bloodType: 'O+',
  emergencyContact: 'João da Silva +67077000001',
  joinDate: '2026-01-15',
  contractEndDate: '',
  status: 'ACTIVE',
};

/** Localised, human-readable description of every column (second sheet of the .xlsx template). */
export function templateGuide(locale: Locale): TemplateGuideRow[] {
  const fields = getMessages(locale).persons.fields as Record<string, string>;
  const common = getMessages(locale).common;
  return IMPORT_COLUMNS.map((column) => ({
    column,
    label: fields[LABEL_KEY[column]] ?? column,
    required: REQUIRED_COLUMNS.includes(column),
    allowed:
      column === 'category'
        ? PERSON_CATEGORY_VALUES.join(' | ')
        : column === 'status'
          ? PERSON_STATUS_VALUES.join(' | ')
          : column === 'joinDate' || column === 'contractEndDate'
            ? 'YYYY-MM-DD'
            : column === 'bloodType'
              ? 'A+ A- B+ B- AB+ AB- O+ O-'
              : column === 'departmentCode'
                ? 'Department code'
                : '',
    example: EXAMPLE_ROW[column] || common.optional,
  }));
}
