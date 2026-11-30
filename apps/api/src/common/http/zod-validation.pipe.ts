import { type PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';

/** Validates and transforms with a shared Zod schema; failures become a localised 400. */
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    // ZodError is translated to a localised 400 by AllExceptionsFilter.
    return this.schema.parse(value);
  }
}

export const zodBody = <T>(schema: ZodType<T>) => new ZodValidationPipe(schema);
