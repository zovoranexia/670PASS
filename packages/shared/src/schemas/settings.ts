import { z } from 'zod';
import { BRAND } from '../constants/brand';
import { DEFAULT_LANGUAGE, DEFAULT_TIMEZONE } from '../constants/locale';
import { VERIFICATION_MODE_VALUES } from '../constants/enums';
import { DEFAULT_ID_NUMBER_FORMAT, isValidIdNumberFormat } from '../card/serial';
import { hexColorSchema, languageSchema, requiredText } from './common';

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const systemSettingsSchema = z
  .object({
    orgName: requiredText(120),
    orgShortName: requiredText(24),
    logoUrl: z.string().max(512).nullable().optional(),
    faviconUrl: z.string().max(512).nullable().optional(),
    primaryColor: hexColorSchema.default(BRAND.primary),
    secondaryColor: hexColorSchema.default(BRAND.accent),
    idNumberPrefix: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{1,10}$/, { message: 'validation.invalidPrefix' }),
    idNumberFormat: z
      .string()
      .default(DEFAULT_ID_NUMBER_FORMAT)
      .refine(isValidIdNumberFormat, { message: 'validation.invalidIdFormat' }),
    defaultLanguage: languageSchema.default(DEFAULT_LANGUAGE),
    timezone: z
      .string()
      .default(DEFAULT_TIMEZONE)
      .refine(isValidTimeZone, { message: 'validation.invalidTimezone' }),
    verificationMode: z.enum(VERIFICATION_MODE_VALUES).default('LAN_ONLY'),
    /** Public verifier push target, e.g. https://verify.org.tl (HYBRID_PUBLIC only). */
    hybridPublicEndpoint: z
      .url({ protocol: /^https$/, message: 'validation.httpsRequired' })
      .nullable()
      .optional(),
    /** Write-only: encrypted (AES-256-GCM) before storage, never returned by the API. */
    hybridApiKey: z.string().min(16).max(256).optional(),
    enforceStrictMakerChecker: z.boolean().default(true),
  })
  .superRefine((value, ctx) => {
    if (value.verificationMode === 'HYBRID_PUBLIC' && !value.hybridPublicEndpoint) {
      ctx.addIssue({
        code: 'custom',
        path: ['hybridPublicEndpoint'],
        message: 'validation.hybridEndpointRequired',
      });
    }
  });
export type SystemSettingsInput = z.infer<typeof systemSettingsSchema>;

export const systemSettingsUpdateSchema = systemSettingsSchema;
