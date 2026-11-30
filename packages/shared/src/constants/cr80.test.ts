import { describe, expect, it } from 'vitest';
import { CR80, getCardGeometry, mmToPx, pxToMm } from './cr80';

describe('CR80 geometry', () => {
  it('exports the exact 300 DPI canvas of 1011 x 638 px', () => {
    expect(mmToPx(CR80.WIDTH_MM)).toBe(CR80.WIDTH_PX);
    expect(mmToPx(CR80.HEIGHT_MM)).toBe(CR80.HEIGHT_PX);
    expect(CR80.WIDTH_PX).toBe(1011);
    expect(CR80.HEIGHT_PX).toBe(638);
  });

  it('round-trips mm <-> px within one pixel', () => {
    expect(Math.abs(pxToMm(mmToPx(10)) - 10)).toBeLessThan(25.4 / 300);
  });

  it('landscape trim matches CR80 and swaps for portrait', () => {
    const landscape = getCardGeometry();
    expect(landscape.trim).toMatchObject({
      widthMm: 85.6,
      heightMm: 53.98,
      widthPx: 1011,
      heightPx: 638,
    });
    const portrait = getCardGeometry({ orientation: 'PORTRAIT' });
    expect(portrait.trim.widthMm).toBe(53.98);
    expect(portrait.trim.heightPx).toBe(1011);
  });

  it('adds bleed on all four sides and computes the safe zone', () => {
    const g = getCardGeometry({ bleedMm: 1, safeMarginMm: 3 });
    expect(g.bleed.widthMm).toBeCloseTo(87.6, 2);
    expect(g.bleed.heightMm).toBeCloseTo(55.98, 2);
    expect(g.safe).toMatchObject({ xMm: 3, yMm: 3 });
    expect(g.safe.widthMm).toBeCloseTo(79.6, 2);
  });
});
