/**
 * ISO/IEC 7810 ID-1 (CR80) card geometry.
 * 85.60 x 53.98 mm at 300 DPI = 1011 x 638 px (exact export canvas).
 */
export const MM_PER_INCH = 25.4;

export const CR80 = {
  WIDTH_MM: 85.6,
  HEIGHT_MM: 53.98,
  THICKNESS_MM: 0.76,
  CORNER_RADIUS_MM: 3.18,
  DPI: 300,
  /** Exact pixel canvas at 300 DPI. */
  WIDTH_PX: 1011,
  HEIGHT_PX: 638,
  DEFAULT_BLEED_MM: 1,
  /** Content kept inside this margin survives printer / cutting drift. */
  DEFAULT_SAFE_MARGIN_MM: 3,
} as const;

export const CARD_ORIENTATIONS = ['LANDSCAPE', 'PORTRAIT'] as const;
export type CardOrientation = (typeof CARD_ORIENTATIONS)[number];

export function mmToPx(mm: number, dpi: number = CR80.DPI): number {
  return Math.round((mm / MM_PER_INCH) * dpi);
}

export function pxToMm(px: number, dpi: number = CR80.DPI): number {
  return (px / dpi) * MM_PER_INCH;
}

export interface CardGeometry {
  orientation: CardOrientation;
  dpi: number;
  /** Final trimmed card size. */
  trim: { widthMm: number; heightMm: number; widthPx: number; heightPx: number };
  /** Print canvas including bleed on all four sides (equals trim when bleed is 0). */
  bleed: { marginMm: number; widthMm: number; heightMm: number; widthPx: number; heightPx: number };
  /** Safe content rectangle, in mm from the trim origin. */
  safe: { xMm: number; yMm: number; widthMm: number; heightMm: number };
}

export interface CardGeometryOptions {
  orientation?: CardOrientation;
  dpi?: number;
  bleedMm?: number;
  safeMarginMm?: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function getCardGeometry(options: CardGeometryOptions = {}): CardGeometry {
  const orientation = options.orientation ?? 'LANDSCAPE';
  const dpi = options.dpi ?? CR80.DPI;
  const bleedMm = options.bleedMm ?? 0;
  const safeMarginMm = options.safeMarginMm ?? CR80.DEFAULT_SAFE_MARGIN_MM;

  const landscape = orientation === 'LANDSCAPE';
  const widthMm = landscape ? CR80.WIDTH_MM : CR80.HEIGHT_MM;
  const heightMm = landscape ? CR80.HEIGHT_MM : CR80.WIDTH_MM;

  const bleedWidthMm = round2(widthMm + 2 * bleedMm);
  const bleedHeightMm = round2(heightMm + 2 * bleedMm);

  return {
    orientation,
    dpi,
    trim: {
      widthMm,
      heightMm,
      widthPx: mmToPx(widthMm, dpi),
      heightPx: mmToPx(heightMm, dpi),
    },
    bleed: {
      marginMm: bleedMm,
      widthMm: bleedWidthMm,
      heightMm: bleedHeightMm,
      widthPx: mmToPx(bleedWidthMm, dpi),
      heightPx: mmToPx(bleedHeightMm, dpi),
    },
    safe: {
      xMm: safeMarginMm,
      yMm: safeMarginMm,
      widthMm: round2(widthMm - 2 * safeMarginMm),
      heightMm: round2(heightMm - 2 * safeMarginMm),
    },
  };
}
