/** Client-side image helpers for the Live Capture Studio. Pure functions are unit-tested. */

/** ID portraits are 3:4 (width:height). */
export const PORTRAIT_RATIO = 3 / 4;
export const PORTRAIT_OUTPUT = { width: 900, height: 1200 } as const;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Largest 3:4 crop of a `srcWidth × srcHeight` frame.
 *  - With a detected face: the crop is centred horizontally on the face and positioned so the face
 *    occupies roughly 45% of the crop height with the eyes near the upper third (passport style),
 *    zooming in when the face is small in the frame.
 *  - Without a face: a centred crop slightly biased towards the top (people sit with their head in
 *    the upper half of a webcam frame).
 */
export function computePortraitCrop(
  srcWidth: number,
  srcHeight: number,
  face?: FaceBox | null,
): Rect {
  // Largest possible 3:4 rectangle inside the source
  let cropH = Math.min(srcHeight, srcWidth / PORTRAIT_RATIO);
  let cropW = cropH * PORTRAIT_RATIO;

  if (face && face.width > 0 && face.height > 0) {
    // Zoom so the face is ~45% of the crop height, but never beyond the largest crop
    const desiredH = face.height / 0.45;
    cropH = Math.min(
      cropH,
      Math.max(desiredH, Math.min(srcHeight, srcWidth / PORTRAIT_RATIO) * 0.5),
    );
    cropW = cropH * PORTRAIT_RATIO;
    const faceCx = face.x + face.width / 2;
    const faceCy = face.y + face.height / 2;
    // face centre sits ~42% from the top of the crop
    const x = clamp(faceCx - cropW / 2, 0, srcWidth - cropW);
    const y = clamp(faceCy - cropH * 0.42, 0, srcHeight - cropH);
    return { x, y, width: cropW, height: cropH };
  }

  const x = (srcWidth - cropW) / 2;
  const y = clamp((srcHeight - cropH) * 0.35, 0, srcHeight - cropH);
  return { x, y, width: cropW, height: cropH };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

export interface Adjustments {
  /** 100 = unchanged */
  brightness: number;
  /** 100 = unchanged */
  contrast: number;
}

export const NEUTRAL_ADJUSTMENTS: Adjustments = { brightness: 100, contrast: 100 };

export type DrawableSource = CanvasImageSource & { width?: number; height?: number };

export function sourceSize(source: CanvasImageSource): { width: number; height: number } {
  if (typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement) {
    return { width: source.videoWidth, height: source.videoHeight };
  }
  if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement) {
    return { width: source.naturalWidth, height: source.naturalHeight };
  }
  const s = source as { width: number; height: number };
  return { width: s.width, height: s.height };
}

/** Crops `source` to `crop`, scales to at most the portrait output size and applies the adjustments. */
export function renderPortrait(
  source: CanvasImageSource,
  crop: Rect,
  adjustments: Adjustments = NEUTRAL_ADJUSTMENTS,
  mirror = false,
): HTMLCanvasElement {
  const scale = Math.min(1, PORTRAIT_OUTPUT.width / crop.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(crop.width * scale);
  canvas.height = Math.round(crop.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is not available');
  ctx.filter = `brightness(${adjustments.brightness}%) contrast(${adjustments.contrast}%)`;
  if (mirror) {
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function canvasToBlob(
  canvas: HTMLCanvasElement,
  type = 'image/jpeg',
  quality = 0.92,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Could not encode image'))),
      type,
      quality,
    );
  });
}

interface FaceDetectorLike {
  detect(image: CanvasImageSource): Promise<Array<{ boundingBox: DOMRectReadOnly }>>;
}
declare global {
  interface Window {
    FaceDetector?: new (options?: {
      fastMode?: boolean;
      maxDetectedFaces?: number;
    }) => FaceDetectorLike;
  }
}

/** Uses the browser's built-in Shape Detection API when present (Chromium); otherwise null. */
export async function detectFace(source: CanvasImageSource): Promise<FaceBox | null> {
  if (typeof window === 'undefined' || !window.FaceDetector) return null;
  try {
    const detector = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 3 });
    const faces = await detector.detect(source);
    if (!faces.length) return null;
    // the largest face wins (the person in front of the camera)
    const best = faces.reduce((a, b) =>
      b.boundingBox.width * b.boundingBox.height > a.boundingBox.width * a.boundingBox.height
        ? b
        : a,
    );
    const { x, y, width, height } = best.boundingBox;
    return { x, y, width, height };
  } catch {
    return null;
  }
}

/** Loads a File as an <img> and resolves when decoded (EXIF orientation is applied by the browser). */
export function loadImageFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Invalid image'));
    };
    img.src = url;
  });
}
