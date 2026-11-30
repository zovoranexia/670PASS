import { Injectable } from '@nestjs/common';
import sharp, { type Metadata, type Sharp } from 'sharp';
import { AppException } from '../common/errors/app-exception.js';

/** ID-photo output: 3:4 portrait, comfortably above 300 DPI for a 24 x 31 mm frame. */
export const PORTRAIT_SIZE = { width: 900, height: 1200 } as const;
export const THUMB_SIZE = { width: 150, height: 200 } as const;
const MIN_PORTRAIT = { width: 200, height: 250 } as const;
const MAX_INPUT_PIXELS = 40_000_000;
const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'webp']);

export interface ProcessedPortrait {
  full: Buffer;
  thumbnail: Buffer;
}

/**
 * Every uploaded image is decoded and re-encoded: this strips metadata (GPS/EXIF), neutralises
 * polyglot files and guarantees the stored bytes are exactly the format we claim. SVG is rejected
 * outright (script injection).
 */
@Injectable()
export class ImageService {
  private invalid(code = 'IMAGE_INVALID', key = 'errors.imageInvalid'): AppException {
    return AppException.unprocessable(code, key);
  }

  private async open(input: Buffer): Promise<{ image: Sharp; meta: Metadata }> {
    try {
      const image = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' });
      const meta = await image.metadata();
      if (!meta.format || !ALLOWED_FORMATS.has(meta.format) || !meta.width || !meta.height) {
        throw this.invalid();
      }
      return { image, meta };
    } catch (error) {
      if (error instanceof AppException) throw error;
      throw this.invalid();
    }
  }

  async processPortrait(input: Buffer): Promise<ProcessedPortrait> {
    const { image, meta } = await this.open(input);
    const width = meta.autoOrient?.width ?? meta.width!;
    const height = meta.autoOrient?.height ?? meta.height!;
    if (width < MIN_PORTRAIT.width || height < MIN_PORTRAIT.height) {
      throw this.invalid('IMAGE_TOO_SMALL', 'errors.imageTooSmall');
    }
    try {
      const base = image.rotate().flatten({ background: '#ffffff' });
      const full = await base
        .clone()
        .resize(PORTRAIT_SIZE.width, PORTRAIT_SIZE.height, { fit: 'cover', position: 'attention' })
        .jpeg({ quality: 88, mozjpeg: true })
        .toBuffer();
      const thumbnail = await sharp(full)
        .resize(THUMB_SIZE.width, THUMB_SIZE.height, { fit: 'cover' })
        .jpeg({ quality: 80 })
        .toBuffer();
      return { full, thumbnail };
    } catch {
      throw this.invalid();
    }
  }

  /** Signature: transparent PNG, cropped to the ink, rejected when blank. */
  async processSignature(input: Buffer): Promise<Buffer> {
    const { image } = await this.open(input);
    try {
      const rgba = await image.rotate().ensureAlpha().png().toBuffer();
      const stats = await sharp(rgba).stats();
      const alpha = stats.channels[3];
      // Fully transparent, or opaque and entirely (near-)white: nothing was signed.
      const transparent = !alpha || alpha.max === 0;
      const whiteSheet =
        !!alpha && alpha.min === 255 && stats.channels.slice(0, 3).every((c) => c.min >= 250);
      if (transparent || whiteSheet)
        throw this.invalid('SIGNATURE_EMPTY', 'capture.signatureEmpty');
      return await sharp(rgba)
        .trim({ background: { r: 0, g: 0, b: 0, alpha: 0 }, threshold: 1 })
        .resize({ width: 800, withoutEnlargement: true })
        .png({ compressionLevel: 9 })
        .toBuffer();
    } catch (error) {
      if (error instanceof AppException) throw error;
      throw this.invalid();
    }
  }

  /** Logos, favicons and designer assets: PNG with transparency preserved, bounded size. */
  async processAsset(input: Buffer, maxEdge = 1024): Promise<Buffer> {
    const { image } = await this.open(input);
    try {
      return await image
        .rotate()
        .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
        .png({ compressionLevel: 9 })
        .toBuffer();
    } catch {
      throw this.invalid();
    }
  }
}
