'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Camera, CameraOff, Check, RefreshCw, Upload, VideoOff } from 'lucide-react';
import { Alert } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  NEUTRAL_ADJUSTMENTS,
  PORTRAIT_RATIO,
  canvasToBlob,
  computePortraitCrop,
  detectFace,
  loadImageFile,
  renderPortrait,
  sourceSize,
  type Adjustments,
  type Rect,
} from '@/lib/images';
import { cn } from '@/lib/utils';

type CameraError = 'denied' | 'unavailable' | 'insecure' | null;

/** Oval + shoulders guide drawn over the live preview. */
function FaceGuide() {
  return (
    <svg
      viewBox="0 0 300 400"
      className="pointer-events-none absolute inset-0 size-full"
      aria-hidden
    >
      <defs>
        <mask id="guide-mask">
          <rect width="300" height="400" fill="white" />
          <ellipse cx="150" cy="158" rx="82" ry="106" fill="black" />
        </mask>
      </defs>
      <rect width="300" height="400" fill="rgba(0,0,0,.38)" mask="url(#guide-mask)" />
      <ellipse
        cx="150"
        cy="158"
        rx="82"
        ry="106"
        fill="none"
        stroke="white"
        strokeWidth="2"
        strokeDasharray="6 5"
      />
      <path
        d="M40 400 C48 330 100 300 150 300 C200 300 252 330 260 400"
        fill="none"
        stroke="white"
        strokeOpacity=".7"
        strokeWidth="2"
        strokeDasharray="6 5"
      />
      <line x1="60" y1="130" x2="240" y2="130" stroke="white" strokeOpacity=".35" strokeWidth="1" />
    </svg>
  );
}

/**
 * Webcam capture with a face guide, automatic 3:4 portrait crop (face-centred when the browser's
 * FaceDetector is available), brightness / contrast adjustment and an upload fallback.
 */
export function PhotoCapture({
  onUse,
  saving,
}: {
  onUse: (blob: Blob) => void | Promise<void>;
  saving?: boolean;
}) {
  const t = useTranslations('capture');
  const tc = useTranslations('common');
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const [live, setLive] = useState(false);
  const [error, setError] = useState<CameraError>(null);
  const [starting, setStarting] = useState(false);
  // review state
  const [source, setSource] = useState<{
    canvas: HTMLCanvasElement | HTMLImageElement;
    crop: Rect;
    mirror: boolean;
  } | null>(null);
  const [adjust, setAdjust] = useState<Adjustments>(NEUTRAL_ADJUSTMENTS);
  const [processing, setProcessing] = useState(false);
  const [fileError, setFileError] = useState(false);

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setLive(false);
  }, []);

  useEffect(() => stop, [stop]);

  const start = async () => {
    setError(null);
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setError('insecure');
      return;
    }
    setStarting(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      });
      streamRef.current = stream;
      setSource(null);
      setLive(true);
    } catch (e) {
      const name = e instanceof DOMException ? e.name : '';
      setError(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'unavailable');
    } finally {
      setStarting(false);
    }
  };

  // Attach the stream once the <video> exists.
  useEffect(() => {
    const video = videoRef.current;
    if (live && video && streamRef.current) {
      video.srcObject = streamRef.current;
      void video.play().catch(() => undefined);
    }
  }, [live]);

  const reviewFrom = async (image: CanvasImageSource & { width?: number }, mirror: boolean) => {
    setProcessing(true);
    try {
      const { width, height } = sourceSize(image);
      const face = await detectFace(image);
      const crop = computePortraitCrop(width, height, face);
      setAdjust(NEUTRAL_ADJUSTMENTS);
      setSource({ canvas: image as HTMLCanvasElement, crop, mirror });
    } finally {
      setProcessing(false);
    }
  };

  const capture = async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    // snapshot the frame (the video keeps running until stop)
    const snap = document.createElement('canvas');
    snap.width = video.videoWidth;
    snap.height = video.videoHeight;
    snap.getContext('2d')?.drawImage(video, 0, 0);
    stop();
    await reviewFrom(snap, false);
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setFileError(false);
    try {
      const img = await loadImageFile(file);
      stop();
      await reviewFrom(img, false);
    } catch {
      setFileError(true);
    }
  };

  // Redraw the review preview whenever the crop or adjustments change.
  useEffect(() => {
    if (!source || !previewRef.current) return;
    const out = renderPortrait(source.canvas, source.crop, adjust, source.mirror);
    const target = previewRef.current;
    target.width = out.width;
    target.height = out.height;
    target.getContext('2d')?.drawImage(out, 0, 0);
  }, [source, adjust]);

  const acceptPhoto = async () => {
    if (!source) return;
    const out = renderPortrait(source.canvas, source.crop, adjust, source.mirror);
    await onUse(await canvasToBlob(out));
    setSource(null);
  };

  const retake = () => {
    setSource(null);
    void start();
  };

  const errorText =
    error === 'denied'
      ? t('cameraDenied')
      : error === 'insecure'
        ? t('httpsRequired')
        : error === 'unavailable'
          ? t('cameraUnavailable')
          : null;

  return (
    <div className="grid gap-4">
      <div
        className="relative mx-auto w-full max-w-sm overflow-hidden rounded-xl border bg-black/90"
        style={{ aspectRatio: String(PORTRAIT_RATIO) }}
      >
        {/* review */}
        {source && (
          <canvas
            ref={previewRef}
            className="size-full object-cover"
            aria-label={t('capturePhoto')}
          />
        )}

        {/* live preview — mirrored like a mirror, but the captured pixels are NOT mirrored */}
        {live && !source && (
          <>
            <video
              ref={videoRef}
              playsInline
              muted
              className="size-full -scale-x-100 object-cover"
            />
            <FaceGuide />
          </>
        )}

        {!live && !source && (
          <div className="flex size-full flex-col items-center justify-center gap-3 p-6 text-center text-white/80">
            {error ? (
              <CameraOff className="size-12" strokeWidth={1.3} />
            ) : (
              <VideoOff className="size-12" strokeWidth={1.3} />
            )}
            <p className="text-sm">{errorText ?? t('startCamera')}</p>
          </div>
        )}
        {processing && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/50 text-sm text-white">
            …
          </div>
        )}
      </div>

      {source && (
        <div className="mx-auto grid w-full max-w-sm gap-3">
          <label className="grid gap-1 text-sm">
            <span className="flex justify-between">
              {t('brightness')}{' '}
              <span className="text-muted-foreground tabular-nums">{adjust.brightness}%</span>
            </span>
            <input
              type="range"
              min={60}
              max={150}
              value={adjust.brightness}
              onChange={(e) => setAdjust((a) => ({ ...a, brightness: Number(e.target.value) }))}
              className="accent-[var(--brand-primary)]"
            />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="flex justify-between">
              {t('contrast')}{' '}
              <span className="text-muted-foreground tabular-nums">{adjust.contrast}%</span>
            </span>
            <input
              type="range"
              min={60}
              max={150}
              value={adjust.contrast}
              onChange={(e) => setAdjust((a) => ({ ...a, contrast: Number(e.target.value) }))}
              className="accent-[var(--brand-primary)]"
            />
          </label>
          <p className="text-xs text-muted-foreground">{t('cropRatio')}</p>
        </div>
      )}

      {errorText && (error === 'denied' || error === 'insecure') && (
        <Alert tone="warning">{errorText}</Alert>
      )}
      {fileError && <Alert tone="danger">{t('invalidImage')}</Alert>}

      <div className={cn('flex flex-wrap items-center justify-center gap-2')}>
        {!live && !source && (
          <Button onClick={() => void start()} loading={starting}>
            <Camera /> {t('startCamera')}
          </Button>
        )}
        {live && !source && (
          <>
            <Button variant="accent" onClick={() => void capture()}>
              <Camera /> {t('capturePhoto')}
            </Button>
            <Button variant="outline" onClick={stop}>
              {t('stopCamera')}
            </Button>
          </>
        )}
        {source && (
          <>
            <Button onClick={() => void acceptPhoto()} loading={saving}>
              <Check /> {t('usePhoto')}
            </Button>
            <Button variant="outline" onClick={retake} disabled={saving}>
              <RefreshCw /> {t('retake')}
            </Button>
          </>
        )}
        {!source && (
          <>
            <Button variant="ghost" onClick={() => fileRef.current?.click()}>
              <Upload /> {t('uploadInstead')}
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="sr-only"
              aria-label={tc('upload')}
              onChange={(e) => void onFile(e.target.files?.[0])}
            />
          </>
        )}
      </div>
    </div>
  );
}
