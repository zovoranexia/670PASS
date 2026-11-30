import { z } from 'zod';
import { CONSUMABLE_TYPE_VALUES } from '../constants/enums';
import { optionalText, requiredText } from './common';

const count = z.number().int().min(0).max(10_000_000);

export const consumableCreateSchema = z.object({
  type: z.enum(CONSUMABLE_TYPE_VALUES, { message: 'validation.invalidValue' }),
  name: requiredText(120),
  sku: optionalText(60),
  quantity: count.default(0),
  lowStockThreshold: count.default(0),
  /** Units taken from this item for every successfully printed card (0 = not auto-deducted) */
  consumptionPerCard: z.number().int().min(0).max(1000).default(0),
  unitCostUsd: z.number().min(0).max(1_000_000).nullable().optional(),
});
export type ConsumableCreateInput = z.infer<typeof consumableCreateSchema>;

/** Quantity is changed only through stock-in / adjustments so the ledger stays complete. */
export const consumableUpdateSchema = z.object({
  name: requiredText(120).optional(),
  sku: optionalText(60).optional(),
  lowStockThreshold: count.optional(),
  consumptionPerCard: z.number().int().min(0).max(1000).optional(),
  unitCostUsd: z.number().min(0).max(1_000_000).nullable().optional(),
  isActive: z.boolean().optional(),
});
export type ConsumableUpdateInput = z.infer<typeof consumableUpdateSchema>;

export const stockInSchema = z.object({
  quantity: z.number().int().min(1).max(10_000_000),
  note: optionalText(300),
});
export type StockInInput = z.infer<typeof stockInSchema>;

export const stockAdjustSchema = z.object({
  /** Positive or negative change. */
  delta: z
    .number()
    .int()
    .min(-10_000_000)
    .max(10_000_000)
    .refine((v) => v !== 0, { message: 'validation.invalidValue' }),
  reason: z.enum(['ADJUSTMENT', 'WASTE']),
  note: z.string().trim().min(3, { message: 'validation.reasonTooShort' }).max(300),
});
export type StockAdjustInput = z.infer<typeof stockAdjustSchema>;
