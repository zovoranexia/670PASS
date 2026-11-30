'use client';

import { useTranslations } from 'next-intl';
import type { FieldError } from 'react-hook-form';
import { PASSWORD_MIN_LENGTH } from '@670pass/shared';

/**
 * Shared Zod schemas carry i18n keys (`validation.required`, …) as their messages. This turns a
 * react-hook-form error into the localised text.
 */
export function useFieldError() {
  const t = useTranslations();
  return (error?: FieldError | { message?: string } | null): string | undefined => {
    const key = error?.message;
    if (!key) return undefined;
    if (t.has(key as never))
      return t(key as never, { min: PASSWORD_MIN_LENGTH, max: 120 } as never);
    return key;
  };
}

/** Human message for any thrown value (API errors are already localised by the server). */
export function errorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error) || !error.message) return fallback;
  const details = (error as { details?: unknown }).details;
  if (Array.isArray(details) && details.length > 0) {
    const first = details[0] as { path?: Array<string | number> | string; message?: string };
    const path = Array.isArray(first.path) ? first.path.join('.') : first.path;
    if (first.message)
      return path
        ? `${error.message} (${path}: ${first.message})`
        : `${error.message} (${first.message})`;
  }
  return error.message;
}

/** Maps server-side field errors (`details: [{path, message}]`) onto react-hook-form fields. */
export function serverFieldErrors(error: unknown): Record<string, string> {
  const details = (error as { details?: unknown } | null)?.details;
  const out: Record<string, string> = {};
  if (!Array.isArray(details)) return out;
  for (const d of details as Array<{ path?: Array<string | number> | string; message?: string }>) {
    const path = Array.isArray(d.path) ? d.path.join('.') : d.path;
    if (path && d.message && !(path in out)) out[path] = d.message;
  }
  return out;
}
