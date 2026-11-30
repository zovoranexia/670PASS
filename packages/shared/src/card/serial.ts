/**
 * Card serial / ID-number formatting.
 *
 * Supported tokens in `idNumberFormat`:
 *   {PREFIX}   organisation prefix from settings (e.g. "KTN")
 *   {YYYY}     4-digit year   {YY}  2-digit year   {MM}  2-digit month
 *   {SEQ:n}    zero-padded sequence number, n digits (1..12)
 * Example: "{PREFIX}-{YYYY}-{SEQ:6}" + prefix "KTN", year 2026, seq 42 => "KTN-2026-000042"
 */
export const DEFAULT_ID_NUMBER_FORMAT = '{PREFIX}-{YYYY}-{SEQ:6}';

const TOKEN_PATTERN = /\{(PREFIX|YYYY|YY|MM|SEQ(?::(\d{1,2}))?)\}/g;

export function isValidIdNumberFormat(format: string): boolean {
  const withoutTokens = format.replace(TOKEN_PATTERN, '');
  if (/[{}]/.test(withoutTokens)) return false; // stray / unknown token
  const seqTokens = [...format.matchAll(TOKEN_PATTERN)].filter((m) => m[1]?.startsWith('SEQ'));
  if (seqTokens.length !== 1) return false;
  const width = Number(seqTokens[0]?.[2] ?? '6');
  return Number.isInteger(width) && width >= 1 && width <= 12;
}

export interface SerialContext {
  prefix: string;
  year: number;
  month: number;
  sequence: number;
}

export function formatCardSerial(format: string, context: SerialContext): string {
  if (!isValidIdNumberFormat(format)) {
    throw new Error(`Invalid ID number format: ${format}`);
  }
  if (!Number.isInteger(context.sequence) || context.sequence < 0) {
    throw new Error('Sequence must be a non-negative integer');
  }
  return format.replace(TOKEN_PATTERN, (_match, token: string, width?: string) => {
    if (token === 'PREFIX') return context.prefix;
    if (token === 'YYYY') return String(context.year).padStart(4, '0');
    if (token === 'YY') return String(context.year % 100).padStart(2, '0');
    if (token === 'MM') return String(context.month).padStart(2, '0');
    return String(context.sequence).padStart(Number(width ?? '6'), '0');
  });
}
