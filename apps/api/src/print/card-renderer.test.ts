import { describe, expect, it } from 'vitest';
import * as jsqrModule from 'jsqr';
import sharp from 'sharp';
import { createEmptyDesign, designLayerSchema, type DesignLayer } from '@670pass/shared';
import { buildSampleTemplates } from '../seed/templates.js';
import { CardRenderer, type RenderInput } from './card-renderer.js';

// jsqr is CommonJS: depending on the loader its function is the module itself or its .default
type JsQr = (data: Uint8ClampedArray, width: number, height: number) => { data: string } | null;
const jsQR = ((jsqrModule as unknown as { default?: unknown }).default ??
  jsqrModule) as unknown as JsQr;
const renderer = new CardRenderer();
const PX_PER_MM = 300 / 25.4;

const layer = (extra: Record<string, unknown>): DesignLayer =>
  designLayerSchema.parse({ id: `l-${Math.random().toString(36).slice(2, 8)}`, ...extra });

async function solidPng(r: number, g: number, b: number, width = 40, height = 60): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r, g, b } } })
    .png()
    .toBuffer();
}

function input(layers: DesignLayer[], over: Partial<RenderInput> = {}): RenderInput {
  return {
    orientation: 'LANDSCAPE',
    doc: { ...createEmptyDesign(), layers },
    values: { fullName: 'Maria da Silva', cardSerialNo: 'PASS-2026-000001', orgName: 'Org' },
    photo: null,
    signature: null,
    qrContent: 'https://670pass.example/verify/abc',
    loadAsset: () => Promise.resolve(null),
    ...over,
  };
}

/** RGB of the pixel at (xMm, yMm) of a rendered PNG. */
async function pixelAt(png: Buffer, xMm: number, yMm: number): Promise<[number, number, number]> {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const x = Math.round(xMm * PX_PER_MM);
  const y = Math.round(yMm * PX_PER_MM);
  const i = (y * info.width + x) * info.channels;
  return [data[i]!, data[i + 1]!, data[i + 2]!];
}

/** Share of non-white pixels inside a millimetre box. */
async function inkIn(png: Buffer, x: number, y: number, w: number, h: number): Promise<number> {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  let ink = 0;
  let total = 0;
  for (let py = Math.round(y * PX_PER_MM); py < Math.round((y + h) * PX_PER_MM); py++) {
    for (let px = Math.round(x * PX_PER_MM); px < Math.round((x + w) * PX_PER_MM); px++) {
      const i = (py * info.width + px) * info.channels;
      total++;
      if (data[i]! < 200 || data[i + 1]! < 200 || data[i + 2]! < 200) ink++;
    }
  }
  return ink / total;
}

describe('CardRenderer', () => {
  it('produces the exact CR80 pixel size at 300 DPI (landscape and portrait) with DPI metadata', async () => {
    const landscape = await sharp(await renderer.render(input([]))).metadata();
    expect([landscape.width, landscape.height]).toEqual([1011, 638]);
    expect(landscape.format).toBe('png');
    expect(Math.round(landscape.density ?? 0)).toBe(300);
    expect(landscape.hasAlpha).toBe(false);

    const portrait = await sharp(
      await renderer.render(input([], { orientation: 'PORTRAIT' })),
    ).metadata();
    expect([portrait.width, portrait.height]).toEqual([638, 1011]);
  });

  it('paints the background colour and shapes at exact millimetre positions', async () => {
    const doc = createEmptyDesign();
    doc.background.color = '#102030';
    const png = await renderer.render(
      input(
        [
          layer({
            type: 'shape',
            shape: 'rect',
            fill: '#FF0000',
            xMm: 10,
            yMm: 10,
            widthMm: 20,
            heightMm: 10,
          }),
        ],
        {
          doc: {
            ...doc,
            layers: [
              layer({
                type: 'shape',
                shape: 'rect',
                fill: '#FF0000',
                xMm: 10,
                yMm: 10,
                widthMm: 20,
                heightMm: 10,
              }),
            ],
          },
        },
      ),
    );
    expect(await pixelAt(png, 20, 15)).toEqual([255, 0, 0]);
    expect(await pixelAt(png, 5, 5)).toEqual([16, 32, 48]);
    expect(await pixelAt(png, 31, 15)).toEqual([16, 32, 48]); // just outside the 20 mm width
  });

  it('respects layer order, opacity and visibility', async () => {
    const png = await renderer.render(
      input([
        layer({
          type: 'shape',
          shape: 'rect',
          fill: '#0000FF',
          xMm: 10,
          yMm: 10,
          widthMm: 20,
          heightMm: 20,
        }),
        layer({
          type: 'shape',
          shape: 'rect',
          fill: '#FF0000',
          xMm: 10,
          yMm: 10,
          widthMm: 20,
          heightMm: 20,
          opacity: 0.5,
        }),
        layer({
          type: 'shape',
          shape: 'rect',
          fill: '#00FF00',
          xMm: 10,
          yMm: 10,
          widthMm: 20,
          heightMm: 20,
          visible: false,
        }),
      ]),
    );
    const [r, g, b] = await pixelAt(png, 20, 20);
    expect(r).toBeGreaterThan(110);
    expect(r).toBeLessThan(145); // 50 % red over blue
    expect(b).toBeGreaterThan(110);
    expect(g).toBe(0); // the hidden green layer is not drawn
  });

  it('substitutes dynamic fields and draws text', async () => {
    const png = await renderer.render(
      input([
        layer({
          type: 'text',
          text: '{{fullName}}',
          xMm: 5,
          yMm: 5,
          widthMm: 60,
          heightMm: 8,
          fontSizePt: 14,
          fontWeight: 700,
        }),
        layer({
          type: 'text',
          text: '{{unknownField}}',
          xMm: 5,
          yMm: 30,
          widthMm: 60,
          heightMm: 8,
        }),
      ]),
    );
    expect(await inkIn(png, 5, 5, 60, 8)).toBeGreaterThan(0.03);
    expect(await inkIn(png, 5, 30, 60, 8)).toBe(0); // unknown tokens render empty
  });

  it('shrinks long text to fit its box instead of overflowing', async () => {
    const long = 'Maria Fernanda de Jesus Gonçalves Soares Pereira';
    const png = await renderer.render(
      input([
        layer({
          type: 'text',
          text: long,
          xMm: 5,
          yMm: 20,
          widthMm: 40,
          heightMm: 5,
          fontSizePt: 20,
          autoShrink: true,
        }),
      ]),
    );
    // nothing is drawn to the right of the box
    expect(await inkIn(png, 46, 18, 30, 9)).toBe(0);
    expect(await inkIn(png, 5, 20, 40, 5)).toBeGreaterThan(0.02);
  });

  it('draws a scannable QR block and a Code 128 barcode', async () => {
    const png = await renderer.render(
      input([
        layer({ type: 'qr', xMm: 5, yMm: 5, widthMm: 20, heightMm: 20 }),
        layer({
          type: 'barcode',
          value: '{{cardSerialNo}}',
          xMm: 30,
          yMm: 5,
          widthMm: 40,
          heightMm: 12,
        }),
      ]),
    );
    const qrInk = await inkIn(png, 5, 5, 20, 20);
    expect(qrInk).toBeGreaterThan(0.25);
    expect(qrInk).toBeLessThan(0.75);
    expect(await inkIn(png, 30, 5, 40, 8)).toBeGreaterThan(0.3);
    // jsQR-free sanity check: the same QR content must render identically twice (deterministic)
    const again = await renderer.render(
      input([layer({ type: 'qr', xMm: 5, yMm: 5, widthMm: 20, heightMm: 20 })]),
    );
    const first = await renderer.render(
      input([layer({ type: 'qr', xMm: 5, yMm: 5, widthMm: 20, heightMm: 20 })]),
    );
    expect(again.equals(first)).toBe(true);
  });

  it('prints a QR code that decodes back to the exact content', async () => {
    const content = 'https://670pass.example/verify/f2974cae-69d7-4273-9f02-8f9465550a3d';
    const png = await renderer.render(
      input([layer({ type: 'qr', xMm: 5, yMm: 5, widthMm: 20, heightMm: 20 })], {
        qrContent: content,
      }),
    );
    const { data, info } = await sharp(png)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const decoded = jsQR(new Uint8ClampedArray(data), info.width, info.height);
    expect(decoded?.data).toBe(content);
  });

  it('crops the holder photo to fill a circular frame and leaves the corners empty', async () => {
    const png = await renderer.render(
      input(
        [layer({ type: 'photo', shape: 'circle', xMm: 10, yMm: 10, widthMm: 24, heightMm: 24 })],
        { photo: await solidPng(200, 0, 0, 60, 90) },
      ),
    );
    expect(await pixelAt(png, 22, 22)).toEqual([200, 0, 0]); // centre
    expect(await pixelAt(png, 10.8, 10.8)).toEqual([255, 255, 255]); // corner outside the circle
  });

  it('renders the UV overlay as single-ink black on white', async () => {
    const png = await renderer.render(
      input(
        [
          layer({
            type: 'shape',
            shape: 'rect',
            fill: '#E6511A',
            xMm: 10,
            yMm: 10,
            widthMm: 20,
            heightMm: 10,
          }),
          layer({
            type: 'text',
            text: 'UV',
            color: '#ff00ff',
            xMm: 40,
            yMm: 10,
            widthMm: 20,
            heightMm: 10,
            fontSizePt: 20,
          }),
        ],
        { uv: true },
      ),
    );
    expect(await pixelAt(png, 20, 15)).toEqual([0, 0, 0]);
    expect(await pixelAt(png, 2, 2)).toEqual([255, 255, 255]);
    // text is black ink too, never magenta
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    let magenta = 0;
    for (let i = 0; i < data.length; i += info.channels) {
      if (data[i]! > 200 && data[i + 1]! < 60 && data[i + 2]! > 200) magenta++;
    }
    expect(magenta).toBe(0);
  });

  it('renders every seeded sample template (front and back) without error', async () => {
    for (const tpl of buildSampleTemplates()) {
      for (const doc of [tpl.front, tpl.back]) {
        const png = await renderer.render(
          input([], {
            doc,
            orientation: tpl.orientation,
            photo: await solidPng(90, 120, 140, 90, 120),
          }),
        );
        const meta = await sharp(png).metadata();
        expect(meta.width).toBe(tpl.orientation === 'LANDSCAPE' ? 1011 : 638);
        expect(meta.height).toBe(tpl.orientation === 'LANDSCAPE' ? 638 : 1011);
      }
    }
  });
});
