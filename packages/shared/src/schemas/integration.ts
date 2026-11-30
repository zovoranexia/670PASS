import { z } from 'zod';
import { PERSON_CATEGORY_VALUES } from '../constants/enums';
import { requiredText } from './common';

/** LDAP / Active Directory connector configuration. The bind password is write-only (stored AES-256-GCM). */
export const ldapConfigSchema = z.object({
  host: requiredText(255),
  port: z.number().int().min(1).max(65535).default(636),
  useLdaps: z.boolean().default(true),
  /** Trust only the configured CA when true; never silently disable certificate checks. */
  verifyCertificate: z.boolean().default(true),
  baseDn: requiredText(500),
  bindDn: requiredText(500),
  bindPassword: z.string().min(1).max(256).optional(),
  userFilter: z
    .string()
    .max(500)
    .default('(&(objectClass=user)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))'),
  /** Maps 670PASS person fields to LDAP attribute names. */
  attributeMapping: z
    .object({
      externalId: z.string().default('objectGUID'),
      employeeOrMemberNo: z.string().default('employeeID'),
      fullName: z.string().default('displayName'),
      titleOrRank: z.string().default('title'),
      department: z.string().default('department'),
      email: z.string().default('mail'),
      phone: z.string().default('telephoneNumber'),
    })
    .default({
      externalId: 'objectGUID',
      employeeOrMemberNo: 'employeeID',
      fullName: 'displayName',
      titleOrRank: 'title',
      department: 'department',
      email: 'mail',
      phone: 'telephoneNumber',
    }),
  /** Cron expression (evaluated in Asia/Dili by BullMQ). */
  schedule: z.string().max(60).nullable().optional(),
  enabled: z.boolean().default(false),
  /** Category given to people created from the directory. */
  defaultCategory: z.enum(PERSON_CATEGORY_VALUES).default('PERMANENT_STAFF'),
  /** Create a department when the directory value matches none (code derived from the name). */
  autoCreateDepartments: z.boolean().default(true),
  /**
   * What to do with local LDAP-sourced people that vanished from the directory. SUSPEND triggers
   * automatic card revocation, so a safety brake aborts the run if it would affect > 20% of people.
   */
  missingPolicy: z.enum(['IGNORE', 'SUSPEND']).default('IGNORE'),
});
export type LdapConfigInput = z.infer<typeof ldapConfigSchema>;

/**
 * Optional overrides for "Test connection". Deliberately has NO defaults: `ldapConfigSchema.partial()`
 * would re-apply them (port 636, LDAPS on, ...) and silently override the saved connector settings.
 */
export const ldapTestOverrideSchema = z
  .object({
    host: requiredText(255),
    port: z.number().int().min(1).max(65535),
    useLdaps: z.boolean(),
    verifyCertificate: z.boolean(),
    baseDn: requiredText(500),
    bindDn: requiredText(500),
    bindPassword: z.string().min(1).max(256),
    userFilter: z.string().max(500),
  })
  .partial();
export type LdapTestOverride = z.infer<typeof ldapTestOverrideSchema>;

export const apiKeyCreateSchema = z.object({
  name: requiredText(80),
  /** Optional narrowing; defaults to full inbound-integration access. */
  scopes: z
    .array(z.enum(['persons:upsert', 'persons:status']))
    .default(['persons:upsert', 'persons:status']),
});
export type ApiKeyCreateInput = z.infer<typeof apiKeyCreateSchema>;

/** Headers required on inbound integration calls (API key + HMAC-SHA256 over `${timestamp}.${rawBody}`). */
export const INTEGRATION_HEADERS = {
  API_KEY: 'x-api-key',
  TIMESTAMP: 'x-timestamp',
  SIGNATURE: 'x-signature',
} as const;

/** Maximum clock skew accepted for inbound HMAC requests (replay protection). */
export const INTEGRATION_MAX_SKEW_SECONDS = 300;

export const importModeSchema = z.object({
  dryRun: z.boolean().default(true),
  updateExisting: z.boolean().default(true),
});
export type ImportModeInput = z.infer<typeof importModeSchema>;
