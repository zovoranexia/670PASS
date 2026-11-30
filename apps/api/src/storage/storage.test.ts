import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { AppException } from '../common/errors/app-exception.js';
import { decryptBytes, encryptBytes } from '../common/crypto/aes-gcm.js';
import { ImageService, PORTRAIT_SIZE, THUMB_SIZE } from './image.service.js';
import { MemoryObjectStore } from './object-store.js';
import { StorageService, contentTypeForKey } from './storage.service.js';

const config = { masterKey: randomBytes(32) } as never;

describe('encrypted object storage', () => {
  it('stores only ciphertext and round-trips the plaintext', async () => {
    const raw = new MemoryObjectStore();
    const storage = new StorageService(raw, config);
    const secret = Buffer.from('PORTRAIT-BYTES-THAT-MUST-NOT-LEAK');
    await storage.put('persons/abc/photo.jpg', secret);

    const stored = raw.objects.get('persons/abc/photo.jpg')!;
    expect(stored.includes(secret)).toBe(false);
    expect(stored.subarray(0, 5).toString()).toBe('670E1');
    expect(await storage.get('persons/abc/photo.jpg')).toEqual({
      data: secret,
      contentType: 'image/jpeg',
    });
    expect(await storage.get('persons/missing.jpg')).toBeNull();
    expect(await storage.exists('persons/abc/photo.jpg')).toBe(true);
    await storage.delete('persons/abc/photo.jpg');
    expect(await storage.exists('persons/abc/photo.jpg')).toBe(false);
  });

  it('rejects a blob copied to another key (AAD binds ciphertext to its location) and bit flips', async () => {
    const raw = new MemoryObjectStore();
    const storage = new StorageService(raw, config);
    await storage.put('persons/a/photo.jpg', Buffer.from('A'));
    raw.objects.set('persons/b/photo.jpg', raw.objects.get('persons/a/photo.jpg')!);
    await expect(storage.get('persons/b/photo.jpg')).rejects.toThrow();

    const tampered = Buffer.from(raw.objects.get('persons/a/photo.jpg')!);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 1;
    raw.objects.set('persons/a/photo.jpg', tampered);
    await expect(storage.get('persons/a/photo.jpg')).rejects.toThrow();
  });

  it('binary encrypt/decrypt guards key size and format', () => {
    const key = randomBytes(32);
    const blob = encryptBytes(Buffer.from('x'), key, 'aad');
    expect(decryptBytes(blob, key, 'aad').toString()).toBe('x');
    expect(() => decryptBytes(blob, randomBytes(32), 'aad')).toThrow();
    expect(() => decryptBytes(Buffer.from('not encrypted at all, sorry'), key, 'aad')).toThrow(
      /Not an encrypted/,
    );
    expect(() => encryptBytes(Buffer.from('x'), randomBytes(8), 'aad')).toThrow(/32-byte/);
  });

  it('maps extensions to content types', () => {
    expect(contentTypeForKey('a/b.PNG')).toBe('image/png');
    expect(contentTypeForKey('a/b.jpg')).toBe('image/jpeg');
    expect(contentTypeForKey('a/b.bin')).toBe('application/octet-stream');
  });
});

const noisy = (w: number, h: number, channels: 3 | 4 = 3) => {
  const raw = Buffer.alloc(w * h * channels);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 13 + (i >> 8)) & 0xff;
  return sharp(raw, { raw: { width: w, height: h, channels } });
};

describe('ImageService', () => {
  const images = new ImageService();

  it('normalises any portrait to a 3:4 JPEG plus a thumbnail', async () => {
    for (const [w, h] of [
      [800, 800],
      [1600, 900],
      [600, 1200],
    ] as const) {
      const { full, thumbnail } = await images.processPortrait(await noisy(w, h).png().toBuffer());
      const fm = await sharp(full).metadata();
      expect(fm).toMatchObject({
        format: 'jpeg',
        width: PORTRAIT_SIZE.width,
        height: PORTRAIT_SIZE.height,
      });
      const tm = await sharp(thumbnail).metadata();
      expect(tm).toMatchObject({
        format: 'jpeg',
        width: THUMB_SIZE.width,
        height: THUMB_SIZE.height,
      });
    }
  });

  it('strips EXIF metadata including GPS', async () => {
    const withExif = await noisy(500, 700)
      .withExif({ IFD0: { Copyright: 'LEAK-ME' }, IFD3: { GPSLatitudeRef: 'S' } })
      .jpeg()
      .toBuffer();
    expect((await sharp(withExif).metadata()).exif).toBeDefined();
    const { full } = await images.processPortrait(withExif);
    expect((await sharp(full).metadata()).exif).toBeUndefined();
    expect(full.includes(Buffer.from('LEAK-ME'))).toBe(false);
  });

  it('flattens transparency onto white (ID photos have no alpha)', async () => {
    const png = await sharp({
      create: { width: 400, height: 500, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const { full } = await images.processPortrait(png);
    const { channels } = await sharp(full).stats();
    expect(channels[0]!.mean).toBeGreaterThan(240);
  });

  it('rejects non-images, SVG, truncated files and tiny photos', async () => {
    const reject = async (input: Buffer, code: string) => {
      const error = await images.processPortrait(input).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).code).toBe(code);
    };
    await reject(Buffer.from('<?php system($_GET[0]); ?>'), 'IMAGE_INVALID');
    await reject(
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      'IMAGE_INVALID',
    );
    await reject((await noisy(600, 800).jpeg().toBuffer()).subarray(0, 400), 'IMAGE_INVALID');
    await reject(Buffer.alloc(0), 'IMAGE_INVALID');
    await reject(await noisy(100, 100).png().toBuffer(), 'IMAGE_TOO_SMALL');
  });

  it('keeps signature transparency, crops to the ink and rejects blank sheets', async () => {
    const ink = await sharp({
      create: { width: 400, height: 150, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .composite([
        {
          input: {
            create: {
              width: 100,
              height: 8,
              channels: 4,
              background: { r: 0, g: 0, b: 0, alpha: 1 },
            },
          },
          left: 150,
          top: 70,
        },
      ])
      .png()
      .toBuffer();
    const out = await images.processSignature(ink);
    const meta = await sharp(out).metadata();
    expect(meta).toMatchObject({ format: 'png', hasAlpha: true });
    expect(meta.width).toBeLessThan(150); // trimmed

    const blankTransparent = await sharp({
      create: { width: 200, height: 80, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    await expect(images.processSignature(blankTransparent)).rejects.toMatchObject({
      code: 'SIGNATURE_EMPTY',
    });
    const whiteSheet = await sharp({
      create: { width: 200, height: 80, channels: 3, background: '#ffffff' },
    })
      .png()
      .toBuffer();
    await expect(images.processSignature(whiteSheet)).rejects.toMatchObject({
      code: 'SIGNATURE_EMPTY',
    });
  });

  it('bounds logo/asset size and re-encodes to PNG', async () => {
    const big = await noisy(3000, 1500, 4).png().toBuffer();
    const out = await images.processAsset(big, 512);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe('png');
    expect(Math.max(meta.width!, meta.height!)).toBe(512);
    await expect(images.processAsset(Buffer.from('<svg/>'))).rejects.toMatchObject({
      code: 'IMAGE_INVALID',
    });
  });
});
