import { basename, extname } from 'node:path';
import { Injectable } from '@nestjs/common';
import { unzipSync } from 'fflate';
import { AppException } from '../common/errors/app-exception.js';
import type { RequestContext } from '../common/http/request-context.js';
import { PersonsService, type PersonActor } from '../persons/persons.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

const MAX_ENTRIES = 3_000;
const MAX_ENTRY_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 400 * 1024 * 1024;
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

export interface PhotoImportResult {
  dryRun: boolean;
  /** Files found in the archive that look like photos */
  files: number;
  matched: Array<{ file: string; employeeOrMemberNo: string; fullName: string }>;
  unmatched: string[];
  /** Photos that matched a person but could not be stored (bad / tiny / corrupt image) */
  failed: Array<{ file: string; code: string }>;
  applied: number;
  ignored: string[];
}

@Injectable()
export class PhotoZipService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly persons: PersonsService,
  ) {}

  private invalid(): AppException {
    return AppException.unprocessable('ZIP_INVALID', 'errors.zipInvalid');
  }

  /** Unpacks an archive defensively (entry count, per-entry and total size caps, no path tricks). */
  private unpack(buffer: Buffer): Map<string, Uint8Array> {
    let entries = 0;
    let total = 0;
    let tooBig = false;
    let files: Record<string, Uint8Array>;
    try {
      files = unzipSync(new Uint8Array(buffer), {
        filter: (file) => {
          entries++;
          total += file.originalSize;
          if (entries > MAX_ENTRIES || total > MAX_TOTAL_BYTES) tooBig = true;
          const name = file.name;
          const keep =
            !tooBig &&
            !name.endsWith('/') &&
            file.originalSize <= MAX_ENTRY_BYTES &&
            !name.split('/').some((part) => part.startsWith('.') || part === '__MACOSX');
          return keep && IMAGE_EXTENSIONS.has(extname(name).toLowerCase());
        },
      });
    } catch {
      throw this.invalid();
    }
    if (tooBig) throw AppException.unprocessable('ZIP_TOO_LARGE', 'errors.zipInvalid');
    // Never trust folder structure: only the file's base name is used, and names must be unique.
    const out = new Map<string, Uint8Array>();
    for (const [path, data] of Object.entries(files)) {
      if (data.length > MAX_ENTRY_BYTES) continue;
      out.set(basename(path), data);
    }
    return out;
  }

  /** Matches `<employeeOrMemberNo>.jpg|png|webp` files to people. `dryRun` only reports. */
  async run(
    file: { buffer: Buffer },
    options: { dryRun: boolean },
    actor: PersonActor,
    ctx: RequestContext,
  ): Promise<PhotoImportResult> {
    const files = this.unpack(file.buffer);
    const numbers = [...files.keys()].map((n) => n.slice(0, n.length - extname(n).length));
    const people = await this.prisma.person.findMany({
      where: { employeeOrMemberNo: { in: numbers, mode: 'insensitive' } },
      select: { id: true, employeeOrMemberNo: true, fullName: true },
    });
    const byNumber = new Map(people.map((p) => [p.employeeOrMemberNo.toLowerCase(), p]));

    const result: PhotoImportResult = {
      dryRun: options.dryRun,
      files: files.size,
      matched: [],
      unmatched: [],
      failed: [],
      applied: 0,
      ignored: [],
    };
    for (const [name, data] of files) {
      const stem = name.slice(0, name.length - extname(name).length);
      const person = byNumber.get(stem.toLowerCase());
      if (!person) {
        result.unmatched.push(name);
        continue;
      }
      result.matched.push({
        file: name,
        employeeOrMemberNo: person.employeeOrMemberNo,
        fullName: person.fullName,
      });
      if (options.dryRun) continue;
      try {
        await this.persons.setPhoto(person.id, Buffer.from(data), actor, ctx);
        result.applied++;
      } catch (error) {
        result.failed.push({
          file: name,
          code: error instanceof AppException ? error.code : 'ERROR',
        });
      }
    }
    return result;
  }
}
