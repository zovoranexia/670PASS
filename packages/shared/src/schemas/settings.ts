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

/** Field definitions WITHOUT defaults, so a PATCH can never silently reset a value. */
const fields = {
  orgName: requiredText(120),
  orgShortName: requiredText(24),
  logoUrl: z.string().max(512).nullable().optional(),
  faviconUrl: z.string().max(512).nullable().optional(),
  primaryColor: hexColorSchema,
  secondaryColor: hexColorSchema,
  idNumberPrefix: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{1,10}$/, { message: 'validation.invalidPrefix' }),
  idNumberFormat: z
    .string()
    .refine(isValidIdNumberFormat, { message: 'validation.invalidIdFormat' }),
  defaultLanguage: languageSchema,
  timezone: z.string().refine(isValidTimeZone, { message: 'validation.invalidTimezone' }),
  verificationMode: z.enum(VERIFICATION_MODE_VALUES),
  /** Base URL embedded in LAN_ONLY QR codes, e.g. https://670pass.org.local */
  verificationBaseUrl: z
    .url({ protocol: /^https?$/, message: 'validation.invalidUrl' })
    .max(255)
    .nullable()
    .optional(),
  /** Public verifier push target, e.g. https://verify.org.tl (HYBRID_PUBLIC only). */
  hybridPublicEndpoint: z
    .url({ protocol: /^https$/, message: 'validation.httpsRequired' })
    .nullable()
    .optional(),
  /** Write-only: encrypted (AES-256-GCM) before storage, never returned. `null` clears it. */
  hybridApiKey: z.string().min(16).max(256).nullable().optional(),
  enforceStrictMakerChecker: z.boolean(),
};

function hybridNeedsEndpoint(
  value: { verificationMode?: string; hybridPublicEndpoint?: string | null },
  ctx: z.RefinementCtx,
) {
  if (value.verificationMode === 'HYBRID_PUBLIC' && !value.hybridPublicEndpoint) {
    ctx.addIssue({
      code: 'custom',
      path: ['hybridPublicEndpoint'],
      message: 'validation.hybridEndpointRequired',
    });
  }
}

/** Complete settings document (defaults applied) — validated after merging a patch. */
export const systemSettingsSchema = z
  .object({
    ...fields,
    primaryColor: fields.primaryColor.default(BRAND.primary),
    secondaryColor: fields.secondaryColor.default(BRAND.accent),
    idNumberFormat: fields.idNumberFormat.default(DEFAULT_ID_NUMBER_FORMAT),
    defaultLanguage: fields.defaultLanguage.default(DEFAULT_LANGUAGE),
    timezone: fields.timezone.default(DEFAULT_TIMEZONE),
    verificationMode: fields.verificationMode.default('LAN_ONLY'),
    enforceStrictMakerChecker: fields.enforceStrictMakerChecker.default(true),
  })
  .superRefine(hybridNeedsEndpoint);
export type SystemSettingsInput = z.infer<typeof systemSettingsSchema>;

/** Body of `PATCH /settings`: any subset of fields, no defaults. */
export const systemSettingsPatchSchema = z.object(fields).partial();
export type SystemSettingsPatch = z.infer<typeof systemSettingsPatchSchema>;

export const systemSettingsUpdateSchema = systemSettingsPatchSchema;
