import { type PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';

/** Validates and transforms with a shared Zod schema; failures become a localised 400. */
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    // A request with no body at all is treated as {} so that optional-field schemas accept it and
    // required fields are reported individually. ZodError becomes a localised 400 in the filter.
    return this.schema.parse(value === undefined ? {} : value);
  }
}

export const zodBody = <T>(schema: ZodType<T>) => new ZodValidationPipe(schema);
