'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import jsQR from 'jsqr';
import { Camera, CameraOff } from 'lucide-react';
import { Alert } from '@/components/ui/card';
import { Button } from '@/components/ui/button';

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<Array<{ rawValue: string }>>;
}
declare global {
  interface Window {
    BarcodeDetector?: new (options?: { formats: string[] }) => BarcodeDetectorLike;
  }
}

/**
 * Camera QR scanner. Uses the native BarcodeDetector where available (fast, battery friendly) and
 * jsQR otherwise. `onScan` fires once per detection; the scanner then pauses until `resume` /
 * the parent restarts it by toggling `active`.
 */
export function QrScanner({
  active,
  onScan,
  onActiveChange,
}: {
  active: boolean;
  onScan: (text: string) => void;
  onActiveChange: (active: boolean) => void;
}) {
  const t = useTranslations();
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [error, setError] = useState<'denied' | 'unavailable' | 'insecure' | null>(null);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  useEffect(() => {
    if (!active) {
      stop();
      return;
    }
    let cancelled = false;
    let raf = 0;
    let lastScan = 0;

    const run = async () => {
      setError(null);
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setError('insecure');
        onActiveChange(false);
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play().catch(() => undefined);
      } catch (e) {
        const name = e instanceof DOMException ? e.name : '';
        setError(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'unavailable');
        onActiveChange(false);
        return;
      }

      const detector = window.BarcodeDetector
        ? new window.BarcodeDetector({ formats: ['qr_code'] })
        : null;
      canvasRef.current ??= document.createElement('canvas');

      const tick = async (time: number) => {
        if (cancelled) return;
        const video = videoRef.current;
        if (video && video.readyState >= 2 && video.videoWidth > 0 && time - lastScan > 120) {
          lastScan = time;
          let text: string | null = null;
          try {
            if (detector) {
              const found = await detector.detect(video);
              text = found[0]?.rawValue ?? null;
            } else {
              const canvas = canvasRef.current!;
              // downscale: jsQR cost grows with pixels and 640px is plenty for a card QR
              const scale = Math.min(1, 640 / video.videoWidth);
              canvas.width = Math.round(video.videoWidth * scale);
              canvas.height = Math.round(video.videoHeight * scale);
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              ctx?.drawImage(video, 0, 0, canvas.width, canvas.height);
              const image = ctx?.getImageData(0, 0, canvas.width, canvas.height);
              if (image)
                text =
                  jsQR(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' })
                    ?.data ?? null;
            }
          } catch {
            /* a bad frame is not an error */
          }
          if (text) {
            navigator.vibrate?.(60);
            onActiveChange(false);
            onScanRef.current(text);
            return;
          }
        }
        raf = requestAnimationFrame((t2) => void tick(t2));
      };
      raf = requestAnimationFrame((t2) => void tick(t2));
    };
    void run();

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      stop();
    };
  }, [active, onActiveChange, stop]);

  const message =
    error === 'denied'
      ? t('capture.cameraDenied')
      : error === 'insecure'
        ? t('capture.httpsRequired')
        : error === 'unavailable'
          ? t('capture.cameraUnavailable')
          : null;

  return (
    <div className="grid gap-3">
      <div className="relative mx-auto aspect-square w-full max-w-sm overflow-hidden rounded-2xl bg-black">
        {active ? (
          <>
            <video ref={videoRef} playsInline muted className="size-full object-cover" />
            <div
              className="pointer-events-none absolute inset-8 rounded-2xl border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]"
              aria-hidden
            >
              <span className="absolute inset-x-2 top-1/2 h-0.5 animate-pulse bg-brand-accent" />
            </div>
            <p className="absolute inset-x-0 bottom-3 text-center text-xs text-white/90">
              {t('verify.scanning')}
            </p>
          </>
        ) : (
          <div className="flex size-full flex-col items-center justify-center gap-2 p-6 text-center text-white/80">
            {error ? (
              <CameraOff className="size-12" strokeWidth={1.3} />
            ) : (
              <Camera className="size-12" strokeWidth={1.3} />
            )}
            <p className="text-sm">{message ?? t('verify.scan')}</p>
          </div>
        )}
      </div>
      {message && <Alert tone="warning">{message}</Alert>}
      <div className="flex justify-center">
        <Button
          onClick={() => onActiveChange(!active)}
          variant={active ? 'outline' : 'default'}
          size="lg"
        >
          <Camera /> {active ? t('capture.stopCamera') : t('verify.scan')}
        </Button>
      </div>
    </div>
  );
}
