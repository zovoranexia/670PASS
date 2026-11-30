import { z } from 'zod';
import { LANGUAGES } from '../constants/locale';

/**
 * Validation messages are i18n keys (resolved against the `validation.*` namespace of
 * `@670pass/i18n` by the API's exception filter and by the web forms).
 */
export const uuidSchema = z.uuid({ message: 'validation.invalidId' });
export const isoDateSchema = z.iso.date({ message: 'validation.invalidDate' });
export const isoDateTimeSchema = z.iso.datetime({
  offset: true,
  message: 'validation.invalidDate',
});
export const languageSchema = z.enum(LANGUAGES, { message: 'validation.invalidLanguage' });
export const hexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, { message: 'validation.invalidColor' });

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  search: z.string().trim().max(120).optional(),
  sortBy: z.string().max(60).optional(),
  sortDir: z.enum(['asc', 'desc']).default('asc'),
});
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

/** Trimmed, non-empty string with a max length. */
export const requiredText = (max: number) =>
  z
    .string({ message: 'validation.required' })
    .trim()
    .min(1, { message: 'validation.required' })
    .max(max, { message: 'validation.tooLong' });

export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, { message: 'validation.tooLong' })
    .optional()
    .nullable()
    .transform((v) => (v === '' ? null : (v ?? null)));
