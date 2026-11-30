import { fitFontSize as sharedFit } from '@670pass/shared';

let ctx: CanvasRenderingContext2D | null = null;

function context(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  ctx ??= document.createElement('canvas').getContext('2d');
  return ctx;
}

export interface FontSpec {
  family: string;
  weight: number;
  italic: boolean;
  letterSpacingPx?: number;
}

export function measureTextWidth(text: string, sizePx: number, font: FontSpec): number {
  const c = context();
  if (!c) return text.length * sizePx * 0.55;
  c.font = `${font.italic ? 'italic ' : ''}${font.weight} ${sizePx}px "${font.family}"`;
  return c.measureText(text).width + (font.letterSpacingPx ?? 0) * Math.max(0, text.length - 1);
}

/**
 * Largest font size at which the wrapped text fits the box. The algorithm lives in @670pass/shared
 * so the server-side 300 DPI renderer shrinks text exactly like this preview does.
 */
export function fitFontSize(
  text: string,
  widthPx: number,
  heightPx: number,
  maxPx: number,
  minPx: number,
  font: FontSpec,
): number {
  return sharedFit(text, widthPx, heightPx, maxPx, minPx, (t, size) => measureTextWidth(t, size, font));
}
