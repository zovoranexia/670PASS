import { describe, expect, it } from 'vitest';
import { PORTRAIT_RATIO, clamp, computePortraitCrop } from '@/lib/images';

const within = (r: { x: number; y: number; width: number; height: number }, w: number, h: number) =>
  r.x >= -1e-6 && r.y >= -1e-6 && r.x + r.width <= w + 1e-6 && r.y + r.height <= h + 1e-6;

describe('computePortraitCrop', () => {
  it('returns the largest centred 3:4 crop for a landscape webcam frame', () => {
    const crop = computePortraitCrop(1280, 960);
    expect(crop.width / crop.height).toBeCloseTo(PORTRAIT_RATIO, 5);
    expect(crop.height).toBe(960);
    expect(crop.x).toBeCloseTo((1280 - crop.width) / 2, 5);
    expect(within(crop, 1280, 960)).toBe(true);
  });

  it('fits a portrait or square source without leaving the frame', () => {
    for (const [w, h] of [
      [800, 800],
      [600, 1200],
      [1080, 1920],
      [3000, 500],
    ] as const) {
      const crop = computePortraitCrop(w, h);
      expect(crop.width / crop.height).toBeCloseTo(PORTRAIT_RATIO, 4);
      expect(within(crop, w, h)).toBe(true);
    }
  });

  it('centres the crop on a detected face and zooms to it', () => {
    const face = { x: 800, y: 300, width: 200, height: 240 };
    const crop = computePortraitCrop(1920, 1080, face);
    expect(within(crop, 1920, 1080)).toBe(true);
    expect(crop.width / crop.height).toBeCloseTo(PORTRAIT_RATIO, 4);
    const faceCx = face.x + face.width / 2;
    expect(crop.x + crop.width / 2).toBeCloseTo(faceCx, 0);
    // the face fills roughly 45% of the crop height (but never zooms beyond the frame)
    expect(face.height / crop.height).toBeGreaterThan(0.3);
    expect(face.height / crop.height).toBeLessThan(0.6);
  });

  it('keeps the crop inside the frame when the face is at an edge', () => {
    const crop = computePortraitCrop(1280, 720, { x: 0, y: 0, width: 120, height: 150 });
    expect(within(crop, 1280, 720)).toBe(true);
    const right = computePortraitCrop(1280, 720, { x: 1160, y: 560, width: 120, height: 150 });
    expect(within(right, 1280, 720)).toBe(true);
  });

  it('ignores an empty face box', () => {
    expect(computePortraitCrop(1280, 960, { x: 5, y: 5, width: 0, height: 0 })).toEqual(
      computePortraitCrop(1280, 960),
    );
  });
});

describe('clamp', () => {
  it('limits a value to the range', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-3, 0, 10)).toBe(0);
    expect(clamp(99, 0, 10)).toBe(10);
  });
});
