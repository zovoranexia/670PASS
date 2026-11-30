import { createCanvas, loadImage, type Image, type SKRSContext2D } from '@napi-rs/canvas';
import JsBarcode from 'jsbarcode';
import QRCode from 'qrcode';
import sharp from 'sharp';
import {
  CR80,
  TEXT_LINE_HEIGHT,
  fitFontSize,
  getCardGeometry,
  renderTemplateString,
  wrapText,
  type CardOrientation,
  type DesignDocument,
  type DesignLayer,
  type DynamicFieldValues,
} from '@670pass/shared';
import { ensureFonts, fontStack } from './fonts.js';

/** 1 pt = 1/72 in = 25.4/72 mm */
const PT_TO_MM = 25.4 / 72;

export interface RenderInput {
  orientation: CardOrientation;
  doc: DesignDocument;
  values: DynamicFieldValues;
  /** Holder portrait (JPEG/PNG bytes) — null when none */
  photo: Buffer | null;
  /** Transparent signature PNG — null when none */
  signature: Buffer | null;
  /** Exact text the QR code encodes (URL, signed offline payload, …) */
  qrContent: string;
  /** Resolves stored template assets (`assets/<uuid>.png`, `branding/logo.png`) */
  loadAsset: (key: string) => Promise<Buffer | null>;
  /** UV security overlay: single-ink (black on white) artwork for the UV panel */
  uv?: boolean;
  dpi?: number;
}

interface Env {
  ctx: SKRSContext2D;
  /** pixels per millimetre */
  k: number;
  input: RenderInput;
  ink: (color: string) => string;
  images: Map<string, Promise<Image | null>>;
}

/**
 * Draws a card design at print resolution. The drawing code mirrors the designer canvas
 * (apps/web/src/features/designer/card-canvas.tsx): same geometry in millimetres, same text
 * wrapping / auto-shrink (shared algorithm), same photo cropping and layer order.
 * The output is the trimmed CR80 (1011 × 638 px at 300 DPI, or portrait), flat RGB, with DPI
 * metadata so a printer driver does not rescale it.
 */
export class CardRenderer {
  constructor() {
    ensureFonts();
  }

  async render(input: RenderInput): Promise<Buffer> {
    const dpi = input.dpi ?? CR80.DPI;
    const geometry = getCardGeometry({ orientation: input.orientation, dpi });
    const { widthPx, heightPx } = geometry.trim;
    const canvas = createCanvas(widthPx, heightPx);
    const ctx = canvas.getContext('2d');
    const uv = input.uv === true;
    const env: Env = {
      ctx,
      k: dpi / 25.4,
      input,
      ink: (color) => (uv ? '#000000' : color),
      images: new Map(),
    };

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = uv ? '#ffffff' : input.doc.background.color;
    ctx.fillRect(0, 0, widthPx, heightPx);

    if (!uv && input.doc.background.imageKey) {
      const bg = await this.image(env, input.doc.background.imageKey);
      if (bg) this.drawCover(ctx, bg, 0, 0, widthPx, heightPx);
    }

    for (const layer of input.doc.layers) {
      if (!layer.visible) continue;
      const w = layer.widthMm * env.k;
      const h = layer.heightMm * env.k;
      ctx.save();
      ctx.globalAlpha = layer.opacity;
      if (layer.rotation) {
        // rotate about the centre of the layer box, like the designer
        ctx.translate(
          (layer.xMm + layer.widthMm / 2) * env.k,
          (layer.yMm + layer.heightMm / 2) * env.k,
        );
        ctx.rotate((layer.rotation * Math.PI) / 180);
        ctx.translate(-w / 2, -h / 2);
      } else {
        // Whole-pixel origin: a fractional offset anti-aliases the shared edges of adjacent QR
        // modules / barcode bars into visible hairlines. The error is under half a pixel (0.04 mm).
        ctx.translate(Math.round(layer.xMm * env.k), Math.round(layer.yMm * env.k));
      }
      try {
        await this.drawLayer(env, layer, w, h);
      } finally {
        ctx.restore();
      }
    }

    const png = canvas.toBuffer('image/png');
    return sharp(png)
      .flatten({ background: '#ffffff' })
      .withMetadata({ density: dpi })
      .png({ compressionLevel: 9 })
      .toBuffer();
  }

  // ───────────────────────── helpers ─────────────────────────

  private image(env: Env, key: string): Promise<Image | null> {
    let promise = env.images.get(key);
    if (!promise) {
      promise = env.input
        .loadAsset(key)
        .then((buf) => (buf ? loadImage(buf) : null))
        .catch(() => null);
      env.images.set(key, promise);
    }
    return promise;
  }

  private async buffer(env: Env, key: 'photo' | 'signature'): Promise<Image | null> {
    const cacheKey = `@${key}`;
    let promise = env.images.get(cacheKey);
    if (!promise) {
      const buf = env.input[key];
      promise = buf ? loadImage(buf).catch(() => null) : Promise.resolve(null);
      env.images.set(cacheKey, promise);
    }
    return promise;
  }

  /** object-fit: cover */
  private drawCover(ctx: SKRSContext2D, img: Image, x: number, y: number, w: number, h: number) {
    const target = w / h;
    const source = img.width / img.height;
    const sw = source > target ? img.height * target : img.width;
    const sh = source > target ? img.height : img.width / target;
    ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, x, y, w, h);
  }

  private drawContain(ctx: SKRSContext2D, img: Image, w: number, h: number) {
    const r = Math.min(w / img.width, h / img.height);
    const dw = img.width * r;
    const dh = img.height * r;
    ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }

  private shapePath(
    ctx: SKRSContext2D,
    shape: 'rect' | 'rounded-rect' | 'ellipse' | 'circle',
    w: number,
    h: number,
    radius: number,
  ) {
    ctx.beginPath();
    if (shape === 'ellipse' || shape === 'circle') {
      ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    } else if (shape === 'rounded-rect' && radius > 0) {
      ctx.roundRect(0, 0, w, h, Math.min(radius, w / 2, h / 2));
    } else {
      ctx.rect(0, 0, w, h);
    }
    ctx.closePath();
  }

  // ───────────────────────── layers ─────────────────────────

  private async drawLayer(env: Env, layer: DesignLayer, w: number, h: number): Promise<void> {
    const { ctx, k } = env;
    switch (layer.type) {
      case 'text':
        return this.drawText(env, layer, w, h);

      case 'photo': {
        const img = await this.buffer(env, 'photo');
        const radius = layer.cornerRadiusMm * k;
        ctx.save();
        this.shapePath(ctx, layer.shape === 'circle' ? 'circle' : layer.shape, w, h, radius);
        ctx.clip();
        if (img) this.drawCover(ctx, img, 0, 0, w, h);
        else {
          ctx.fillStyle = env.ink('#d9e3e6');
          ctx.fillRect(0, 0, w, h);
        }
        if (layer.borderWidthMm > 0 && layer.borderColor) {
          // stroked on the clip edge: half falls outside, so double the width to keep it inside
          this.shapePath(ctx, layer.shape === 'circle' ? 'circle' : layer.shape, w, h, radius);
          ctx.lineWidth = layer.borderWidthMm * k * 2;
          ctx.strokeStyle = env.ink(layer.borderColor);
          ctx.stroke();
        }
        ctx.restore();
        return;
      }

      case 'signature': {
        if (layer.borderColor) {
          ctx.strokeStyle = env.ink(layer.borderColor);
          ctx.lineWidth = Math.max(1, 0.2 * k);
          ctx.strokeRect(0, 0, w, h);
        }
        const img = await this.buffer(env, 'signature');
        if (img) this.drawContain(ctx, img, w, h);
        return;
      }

      case 'image': {
        const img = await this.image(env, layer.assetKey);
        if (!img) return;
        if (layer.fit === 'stretch') ctx.drawImage(img, 0, 0, w, h);
        else if (layer.fit === 'cover') {
          ctx.save();
          ctx.beginPath();
          ctx.rect(0, 0, w, h);
          ctx.clip();
          this.drawCover(ctx, img, 0, 0, w, h);
          ctx.restore();
        } else this.drawContain(ctx, img, w, h);
        return;
      }

      case 'qr':
        return this.drawQr(env, layer, w, h);

      case 'barcode':
        return this.drawBarcode(env, layer, w, h);

      case 'shape': {
        const fill = layer.fill ? env.ink(layer.fill) : null;
        const stroke = layer.stroke ? env.ink(layer.stroke) : null;
        const lineWidth = layer.strokeWidthMm * k;
        if (layer.shape === 'line') {
          ctx.beginPath();
          ctx.moveTo(0, h / 2);
          ctx.lineTo(w, h / 2);
          ctx.strokeStyle = stroke ?? fill ?? '#000000';
          ctx.lineWidth = Math.max(lineWidth, 0.3 * k);
          ctx.stroke();
          return;
        }
        this.shapePath(ctx, layer.shape, w, h, layer.cornerRadiusMm * k);
        if (fill) {
          ctx.fillStyle = fill;
          ctx.fill();
        }
        if (stroke && lineWidth > 0) {
          ctx.strokeStyle = stroke;
          ctx.lineWidth = lineWidth;
          ctx.stroke();
        }
        return;
      }
    }
  }

  private drawText(
    env: Env,
    layer: Extract<DesignLayer, { type: 'text' }>,
    w: number,
    h: number,
  ): void {
    const { ctx, k } = env;
    const raw = renderTemplateString(layer.text, env.input.values);
    const text = layer.uppercase ? raw.toUpperCase() : raw;
    if (!text.trim()) return;

    const stack = fontStack(layer.fontFamily);
    const font = (size: number) =>
      `${layer.italic ? 'italic ' : ''}${layer.fontWeight} ${size}px ${stack}`;
    const spacingPx = layer.letterSpacingPt * PT_TO_MM * k;
    ctx.letterSpacing = `${spacingPx}px`;
    const measure = (t: string, size: number) => {
      ctx.font = font(size);
      return ctx.measureText(t).width;
    };

    const maxPx = layer.fontSizePt * PT_TO_MM * k;
    const minPx = Math.max(3 * PT_TO_MM * k, 1);
    const size = layer.autoShrink ? fitFontSize(text, w, h, maxPx, minPx, measure) : maxPx;
    const lines = wrapText(text, w, size, measure);
    const lineHeight = size * TEXT_LINE_HEIGHT;
    const total = lines.length * lineHeight;
    const top =
      layer.verticalAlign === 'middle'
        ? (h - total) / 2
        : layer.verticalAlign === 'bottom'
          ? h - total
          : 0;

    ctx.font = font(size);
    ctx.fillStyle = env.ink(layer.color);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = layer.align;
    const x = layer.align === 'center' ? w / 2 : layer.align === 'right' ? w : 0;
    lines.forEach((line, i) => {
      const m = ctx.measureText(line);
      const ascent = m.fontBoundingBoxAscent ?? size * 0.9;
      const descent = m.fontBoundingBoxDescent ?? size * 0.25;
      const baseline = top + i * lineHeight + (lineHeight - (ascent + descent)) / 2 + ascent;
      ctx.fillText(line, x, baseline);
    });
    ctx.letterSpacing = '0px';
  }

  private drawQr(
    env: Env,
    layer: Extract<DesignLayer, { type: 'qr' }>,
    w: number,
    h: number,
  ): void {
    const { ctx } = env;
    const qr = QRCode.create(env.input.qrContent || ' ', {
      errorCorrectionLevel: layer.errorCorrection,
    });
    const count = qr.modules.size;
    const quiet = layer.quietZoneModules;
    const size = Math.min(w, h);
    const ox = (w - size) / 2;
    const oy = (h - size) / 2;
    const module = size / (count + quiet * 2);

    ctx.fillStyle = env.ink(layer.background);
    ctx.fillRect(ox, oy, size, size);
    ctx.fillStyle = env.ink(layer.foreground);
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (!qr.modules.get(row, col)) continue;
        // snap edges to whole pixels so neighbouring modules never leave hairline gaps
        const x0 = Math.round(ox + (col + quiet) * module);
        const y0 = Math.round(oy + (row + quiet) * module);
        const x1 = Math.round(ox + (col + quiet + 1) * module);
        const y1 = Math.round(oy + (row + quiet + 1) * module);
        ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      }
    }
  }

  private drawBarcode(
    env: Env,
    layer: Extract<DesignLayer, { type: 'barcode' }>,
    w: number,
    h: number,
  ): void {
    const { ctx } = env;
    const value = renderTemplateString(layer.value, env.input.values);
    if (!value) return;
    const target: { encodings?: Array<{ data: string }> } = {};
    try {
      // The "object" renderer only encodes: we draw the bars ourselves so they stay crisp.
      JsBarcode(target, value, { format: 'CODE128', displayValue: false });
    } catch {
      return; // not encodable as Code 128
    }
    const data = (target.encodings ?? []).map((e) => e.data).join('');
    if (!data) return;

    const textHeight = layer.showText ? h * 0.24 : 0;
    const barsHeight = h - textHeight;
    const unit = w / data.length;
    ctx.fillStyle = env.ink(layer.color);
    let i = 0;
    while (i < data.length) {
      if (data[i] !== '1') {
        i++;
        continue;
      }
      let j = i;
      while (j < data.length && data[j] === '1') j++;
      const x0 = Math.round(i * unit);
      const x1 = Math.round(j * unit);
      ctx.fillRect(x0, 0, Math.max(1, x1 - x0), barsHeight);
      i = j;
    }
    if (layer.showText && textHeight > 0) {
      ctx.font = `500 ${textHeight * 0.85}px ${fontStack('Inter')}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(value, w / 2, barsHeight + textHeight * 0.55);
    }
  }
}
