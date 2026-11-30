import { z } from 'zod';
import { languageSchema, requiredText } from './common';

export const PASSWORD_MIN_LENGTH = 12;

/** Password policy: >= 12 chars with upper, lower, digit and symbol. */
export const passwordSchema = z
  .string({ message: 'validation.required' })
  .min(PASSWORD_MIN_LENGTH, { message: 'validation.passwordTooShort' })
  .max(128, { message: 'validation.tooLong' })
  .refine((v) => /[a-z]/.test(v), { message: 'validation.passwordWeak' })
  .refine((v) => /[A-Z]/.test(v), { message: 'validation.passwordWeak' })
  .refine((v) => /\d/.test(v), { message: 'validation.passwordWeak' })
  .refine((v) => /[^A-Za-z0-9]/.test(v), { message: 'validation.passwordWeak' });

export const totpCodeSchema = z.string().regex(/^\d{6}$/, { message: 'validation.invalidTotp' });

export const loginSchema = z.object({
  username: requiredText(64),
  password: z.string().min(1, { message: 'validation.required' }).max(128),
  totpCode: totpCodeSchema.optional(),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, { message: 'validation.required' }),
    newPassword: passwordSchema,
  })
  .refine((v) => v.currentPassword !== v.newPassword, {
    message: 'validation.passwordSameAsOld',
    path: ['newPassword'],
  });
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export const usernameSchema = z
  .string()
  .trim()
  .min(3, { message: 'validation.tooShort' })
  .max(64, { message: 'validation.tooLong' })
  .regex(/^[a-zA-Z0-9._-]+$/, { message: 'validation.invalidUsername' });

export const userCreateSchema = z.object({
  username: usernameSchema,
  email: z.email({ message: 'validation.invalidEmail' }),
  fullName: requiredText(120),
  password: passwordSchema,
  language: languageSchema.default('en'),
  roleIds: z.array(z.uuid()).min(1, { message: 'validation.required' }),
});
export type UserCreateInput = z.infer<typeof userCreateSchema>;

/** PATCH body: explicit and default-free (a .partial() of the create schema would re-apply its defaults). */
export const userUpdateSchema = z.object({
  email: z.email({ message: 'validation.invalidEmail' }).optional(),
  fullName: requiredText(120).optional(),
  language: languageSchema.optional(),
  isActive: z.boolean().optional(),
  roleIds: z.array(z.uuid()).min(1, { message: 'validation.required' }).optional(),
});
export type UserUpdateInput = z.infer<typeof userUpdateSchema>;

export const updateProfileSchema = z.object({
  fullName: requiredText(120).optional(),
  language: languageSchema.optional(),
});
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
