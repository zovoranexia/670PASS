/**
 * Dynamic `{{field}}` tokens usable in card template text layers and barcode values.
 * The first seven are mandated by the product spec; the rest are convenience extras.
 */
export const DYNAMIC_FIELD_VALUES = [
  'fullName',
  'employeeOrMemberNo',
  'titleOrRank',
  'department',
  'issueDate',
  'expiryDate',
  'cardSerialNo',
  'category',
  'bloodType',
  'orgName',
] as const;
export type DynamicField = (typeof DYNAMIC_FIELD_VALUES)[number];

export type DynamicFieldValues = Partial<Record<DynamicField, string | null | undefined>>;

const FIELD_TOKEN = /\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}/g;

export function isDynamicField(value: string): value is DynamicField {
  return (DYNAMIC_FIELD_VALUES as readonly string[]).includes(value);
}

/** Field names referenced by a template string, in order of appearance (deduplicated). */
export function extractDynamicFields(template: string): string[] {
  const found = new Set<string>();
  for (const match of template.matchAll(FIELD_TOKEN)) {
    if (match[1]) found.add(match[1]);
  }
  return [...found];
}

/** Replace `{{field}}` tokens. Unknown or empty fields render as an empty string. */
export function renderTemplateString(template: string, values: DynamicFieldValues): string {
  return template.replace(FIELD_TOKEN, (_match, name: string) => {
    if (!isDynamicField(name)) return '';
    return values[name] ?? '';
  });
}
