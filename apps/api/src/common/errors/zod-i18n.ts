import type { ZodError, ZodIssue } from 'zod';

/**
 * Shared schemas already return i18n keys for custom messages (`validation.*`). Zod's own default
 * messages ("Too small: expected string...") are mapped onto the same dictionary here so the user
 * never sees English boilerplate in Tetum/Portuguese/Indonesian.
 */
export function zodIssueToKey(issue: ZodIssue): string {
  if (issue.message.startsWith('validation.')) return issue.message;
  switch (issue.code) {
    case 'invalid_union': {
      // e.g. email: z.email().or(z.literal('')) — report the most specific nested problem.
      const branches = ((issue as { errors?: ZodIssue[][] }).errors ?? []).flat();
      const specific = branches.map(zodIssueToKey).find((key) => key !== 'validation.invalidValue');
      return specific ?? 'validation.invalidValue';
    }
    case 'invalid_type':
      // zod 4 reports "received undefined" for missing values
      return /received undefined/i.test(issue.message)
        ? 'validation.required'
        : 'validation.invalidValue';
    case 'too_small':
      return issue.origin === 'string' ? 'validation.tooShort' : 'validation.invalidValue';
    case 'too_big':
      return issue.origin === 'string' ? 'validation.tooLong' : 'validation.invalidValue';
    case 'invalid_format': {
      const format = (issue as { format?: string }).format;
      if (format === 'email') return 'validation.invalidEmail';
      if (format === 'uuid' || format === 'guid') return 'validation.invalidId';
      if (format === 'date' || format === 'datetime') return 'validation.invalidDate';
      return 'validation.invalidValue';
    }
    default:
      return 'validation.invalidValue';
  }
}

export interface ValidationDetail {
  path: string;
  key: string;
}

export function zodErrorToDetails(error: ZodError): ValidationDetail[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    key: zodIssueToKey(issue),
  }));
}
