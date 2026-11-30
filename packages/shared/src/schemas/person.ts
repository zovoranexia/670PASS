import { z } from 'zod';
import {
  BLOOD_TYPE_VALUES,
  PERSON_CATEGORY_VALUES,
  PERSON_STATUS_VALUES,
  SYNC_SOURCE_VALUES,
} from '../constants/enums';
import {
  isoDateSchema,
  optionalText,
  paginationQuerySchema,
  requiredText,
  uuidSchema,
} from './common';

export const employeeNoSchema = z
  .string({ message: 'validation.required' })
  .trim()
  .min(1, { message: 'validation.required' })
  .max(32, { message: 'validation.tooLong' })
  .regex(/^[A-Za-z0-9][A-Za-z0-9._\-/]*$/, { message: 'validation.invalidEmployeeNo' });

const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9 ()-]{6,24}$/, { message: 'validation.invalidPhone' });

const personFields = {
  externalId: optionalText(120),
  employeeOrMemberNo: employeeNoSchema,
  fullName: requiredText(120),
  titleOrRank: optionalText(120),
  departmentId: uuidSchema,
  category: z.enum(PERSON_CATEGORY_VALUES, { message: 'validation.invalidValue' }),
  email: z
    .email({ message: 'validation.invalidEmail' })
    .optional()
    .nullable()
    .or(z.literal('').transform(() => null)),
  phone: phoneSchema
    .optional()
    .nullable()
    .or(z.literal('').transform(() => null)),
  nationalIdNo: optionalText(40),
  bloodType: z.enum(BLOOD_TYPE_VALUES).optional().nullable(),
  emergencyContact: optionalText(200),
  joinDate: isoDateSchema.optional().nullable(),
  contractEndDate: isoDateSchema.optional().nullable(),
  metadata: z.record(z.string(), z.unknown()).optional(),
};

function contractDatesValid(v: { joinDate?: string | null; contractEndDate?: string | null }) {
  return !v.joinDate || !v.contractEndDate || v.contractEndDate >= v.joinDate;
}

export const personCreateSchema = z
  .object(personFields)
  .refine(contractDatesValid, { message: 'validation.endBeforeStart', path: ['contractEndDate'] });
export type PersonCreateInput = z.infer<typeof personCreateSchema>;

export const personUpdateSchema = z
  .object(personFields)
  .partial()
  .refine(contractDatesValid, { message: 'validation.endBeforeStart', path: ['contractEndDate'] });
export type PersonUpdateInput = z.infer<typeof personUpdateSchema>;

export const personStatusChangeSchema = z.object({
  status: z.enum(PERSON_STATUS_VALUES, { message: 'validation.invalidValue' }),
  reason: optionalText(500),
});
export type PersonStatusChangeInput = z.infer<typeof personStatusChangeSchema>;

export const personListQuerySchema = paginationQuerySchema.extend({
  departmentId: uuidSchema.optional(),
  category: z.enum(PERSON_CATEGORY_VALUES).optional(),
  status: z.enum(PERSON_STATUS_VALUES).optional(),
  syncSource: z.enum(SYNC_SOURCE_VALUES).optional(),
});
export type PersonListQuery = z.infer<typeof personListQuerySchema>;

/**
 * Inbound HRIS/CRM payload for `POST /api/v1/integrations/persons/upsert`.
 * Departments are referenced by code so external systems need no knowledge of internal UUIDs.
 */
export const integrationPersonUpsertSchema = z.object({
  externalId: requiredText(120),
  employeeOrMemberNo: employeeNoSchema,
  fullName: requiredText(120),
  titleOrRank: optionalText(120),
  departmentCode: requiredText(40),
  category: z.enum(PERSON_CATEGORY_VALUES),
  email: z.email().optional().nullable(),
  phone: phoneSchema.optional().nullable(),
  nationalIdNo: optionalText(40),
  bloodType: z.enum(BLOOD_TYPE_VALUES).optional().nullable(),
  emergencyContact: optionalText(200),
  joinDate: isoDateSchema.optional().nullable(),
  contractEndDate: isoDateSchema.optional().nullable(),
  status: z.enum(PERSON_STATUS_VALUES).default('ACTIVE'),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type IntegrationPersonUpsertInput = z.infer<typeof integrationPersonUpsertSchema>;

/** Inbound payload for `POST /api/v1/integrations/persons/status`. */
export const integrationPersonStatusSchema = z
  .object({
    externalId: requiredText(120).optional(),
    employeeOrMemberNo: employeeNoSchema.optional(),
    status: z.enum(PERSON_STATUS_VALUES),
    effectiveDate: isoDateSchema.optional(),
    reason: optionalText(500),
  })
  .refine((v) => v.externalId || v.employeeOrMemberNo, {
    message: 'validation.identifierRequired',
    path: ['externalId'],
  });
export type IntegrationPersonStatusInput = z.infer<typeof integrationPersonStatusSchema>;

export const departmentSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, { message: 'validation.required' })
    .max(40)
    .regex(/^[A-Za-z0-9._-]+$/, { message: 'validation.invalidCode' }),
  name: requiredText(120),
  /** Optional localised names, keyed by language code. */
  names: z.record(z.string(), z.string().max(120)).optional(),
  parentId: uuidSchema.nullable().optional(),
});
export type DepartmentInput = z.infer<typeof departmentSchema>;
