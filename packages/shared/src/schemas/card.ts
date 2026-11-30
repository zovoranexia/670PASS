import { z } from 'zod';
import {
  CARD_STATUS_VALUES,
  REPRINT_ONLY_REASON_VALUES,
  REPRINT_REASON_VALUES,
} from '../constants/enums';
import { isoDateSchema, optionalText, paginationQuerySchema, uuidSchema } from './common';

const reasonText = z
  .string({ message: 'validation.required' })
  .trim()
  .min(5, { message: 'validation.reasonTooShort' })
  .max(500, { message: 'validation.tooLong' });

export const cardCreateSchema = z.object({
  personId: uuidSchema,
  /** Omit to auto-bind the default template matching the person's category. */
  templateId: uuidSchema.optional(),
  expiryDate: isoDateSchema.optional(),
});
export type CardCreateInput = z.infer<typeof cardCreateSchema>;

/** Reprinting over an existing card: reason is mandatory and the previous serial is revoked. */
export const cardReprintSchema = z.object({
  previousCardId: uuidSchema,
  reason: z.enum(REPRINT_ONLY_REASON_VALUES, { message: 'validation.reprintReasonRequired' }),
  note: optionalText(500),
  templateId: uuidSchema.optional(),
});
export type CardReprintInput = z.infer<typeof cardReprintSchema>;

export const cardApproveSchema = z.object({ comment: optionalText(500) });
export type CardApproveInput = z.infer<typeof cardApproveSchema>;

/** Rejection requires a mandatory reason. */
export const cardRejectSchema = z.object({ reason: reasonText });
export type CardRejectInput = z.infer<typeof cardRejectSchema>;

export const cardRevokeSchema = z.object({ reason: reasonText });
export type CardRevokeInput = z.infer<typeof cardRevokeSchema>;

export const cardHandoverSchema = z.object({
  /** MinIO object key of the recipient signature / photo proof (uploaded beforehand). */
  handoverProofKey: z.string().min(1).max(512).optional(),
  note: optionalText(500),
});
export type CardHandoverInput = z.infer<typeof cardHandoverSchema>;

export const cardRfidSchema = z.object({
  rfidUid: z
    .string()
    .trim()
    .regex(/^[0-9A-Fa-f]{8,20}$/, { message: 'validation.invalidRfidUid' })
    .transform((v) => v.toUpperCase()),
});
export type CardRfidInput = z.infer<typeof cardRfidSchema>;

export const cardListQuerySchema = paginationQuerySchema.extend({
  status: z.enum(CARD_STATUS_VALUES).optional(),
  personId: uuidSchema.optional(),
  departmentId: uuidSchema.optional(),
  templateId: uuidSchema.optional(),
  reprintReason: z.enum(REPRINT_REASON_VALUES).optional(),
  expiresWithinDays: z.coerce.number().int().min(0).max(3650).optional(),
});
export type CardListQuery = z.infer<typeof cardListQuerySchema>;
