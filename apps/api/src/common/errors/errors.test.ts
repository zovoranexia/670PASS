import { translate } from '@670pass/i18n';
import { loginSchema, personCreateSchema, systemSettingsSchema } from '@670pass/shared';
import { describe, expect, it } from 'vitest';
import type { ZodError } from 'zod';
import { zodErrorToDetails, zodIssueToKey } from './zod-i18n.js';

describe('zod → i18n key mapping', () => {
  const keysFor = (result: { success: boolean; error?: ZodError }) =>
    result.success || !result.error ? [] : zodErrorToDetails(result.error);

  it('keeps the validation.* keys emitted by the shared schemas', () => {
    const details = keysFor(
      systemSettingsSchema.safeParse({
        orgName: 'x',
        orgShortName: 'x',
        idNumberPrefix: 'a!',
        primaryColor: 'red',
      }),
    );
    expect(details.map((d) => d.key)).toEqual(
      expect.arrayContaining(['validation.invalidPrefix', 'validation.invalidColor']),
    );
  });

  it('maps zod defaults (missing / too short / bad email) onto the dictionary', () => {
    const details = keysFor(loginSchema.safeParse({}));
    expect(details.map((d) => d.path).sort()).toEqual(['password', 'username']);
    for (const d of details)
      expect(['validation.required', 'validation.invalidValue']).toContain(d.key);

    const email = keysFor(
      personCreateSchema.safeParse({
        employeeOrMemberNo: 'E1',
        fullName: 'A',
        departmentId: 'not-a-uuid',
        category: 'MEMBER',
        email: 'nope',
      }),
    );
    expect(email.find((d) => d.path === 'departmentId')?.key).toBe('validation.invalidId');
    expect(email.find((d) => d.path === 'email')?.key).toBe('validation.invalidEmail');
  });

  it('every key it can produce exists in all four languages', () => {
    for (const key of [
      'validation.required',
      'validation.tooShort',
      'validation.tooLong',
      'validation.invalidEmail',
      'validation.invalidId',
      'validation.invalidDate',
      'validation.invalidValue',
    ]) {
      for (const locale of ['en', 'tet', 'pt', 'id'] as const)
        expect(translate(locale, key)).not.toBe(key);
    }
  });

  it('is exported for single issues', () => {
    expect(
      zodIssueToKey({ code: 'custom', message: 'validation.endBeforeStart', path: [] } as never),
    ).toBe('validation.endBeforeStart');
  });
});
