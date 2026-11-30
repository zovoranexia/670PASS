import { AppException } from '../errors/app-exception.js';

/** Multer limits per upload kind (bytes). */
export const UPLOAD_LIMITS = {
  image: 8 * 1024 * 1024,
  spreadsheet: 10 * 1024 * 1024,
  zip: 100 * 1024 * 1024,
  license: 256 * 1024,
} as const;

export interface UploadedFileLike {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/** Throws a localised 400 when the multipart field is missing or empty. */
export function requireFile(file: UploadedFileLike | undefined | null): UploadedFileLike {
  if (!file || file.size === 0) {
    throw new AppException(400, 'FILE_REQUIRED', 'errors.fileRequired');
  }
  return file;
}
