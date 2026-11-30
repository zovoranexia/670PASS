'use client';

import { useEffect, useState } from 'react';
import JsBarcode from 'jsbarcode';
import QRCode from 'qrcode';
import { api } from '@/lib/api';

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image'));
    img.src = src;
  });
}

/** API path for a stored template asset (`assets/<uuid>.png`, `branding/logo.png`). */
export function assetPath(key: string): string | null {
  if (key.startsWith('assets/')) return `/templates/${key}`;
  if (key === 'branding/logo.png') return '/branding/logo';
  if (key === 'branding/favicon.png') return '/branding/favicon';
  return null;
}

const cache = new Map<string, Promise<HTMLImageElement>>();

/** Loads an authenticated image (photo, signature, template asset) as an HTMLImageElement. */
export function useApiImage(path: string | null | undefined): HTMLImageElement | null {
  const [image, setImage] = useState<HTMLImageElement | null>(null);

  useEffect(() => {
    if (!path) {
      setImage(null);
      return;
    }
    let cancelled = false;
    let promise = cache.get(path);
    if (!promise) {
      promise = api.blob(path).then(({ blob }) => loadImage(URL.createObjectURL(blob)));
      // personal images must not be cached across edits: only template assets are memoised
      if (path.startsWith('/templates/assets/') || path.startsWith('/branding/'))
        cache.set(path, promise);
    }
    promise.then((img) => !cancelled && setImage(img)).catch(() => !cancelled && setImage(null));
    return () => {
      cancelled = true;
    };
  }, [path]);

  return image;
}

export function useQrImage(
  content: string,
  options: {
    foreground: string;
    background: string;
    errorCorrection: 'L' | 'M' | 'Q' | 'H';
    margin: number;
  },
): HTMLImageElement | null {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const { foreground, background, errorCorrection, margin } = options;
  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(content || ' ', {
      width: 512,
      margin,
      errorCorrectionLevel: errorCorrection,
      color: { dark: foreground, light: background },
    })
      .then(loadImage)
      .then((img) => !cancelled && setImage(img))
      .catch(() => !cancelled && setImage(null));
    return () => {
      cancelled = true;
    };
  }, [content, foreground, background, errorCorrection, margin]);
  return image;
}

export function useBarcodeImage(
  value: string,
  options: { showText: boolean; color: string },
): HTMLCanvasElement | null {
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const { showText, color } = options;
  useEffect(() => {
    if (!value) {
      setCanvas(null);
      return;
    }
    try {
      const c = document.createElement('canvas');
      JsBarcode(c, value, {
        format: 'CODE128',
        displayValue: showText,
        lineColor: color,
        background: 'transparent',
        margin: 0,
        height: 80,
        width: 3,
        fontSize: 22,
        textMargin: 4,
      });
      setCanvas(c);
    } catch {
      setCanvas(null);
    }
  }, [value, showText, color]);
  return canvas;
}
