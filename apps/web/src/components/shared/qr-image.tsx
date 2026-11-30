'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { cn } from '@/lib/utils';

/** Renders text as a QR code (data URL, generated locally — nothing leaves the browser). */
export function QrImage({
  value,
  size = 192,
  className,
  alt,
  errorCorrection = 'M',
}: {
  value: string;
  size?: number;
  className?: string;
  alt: string;
  errorCorrection?: 'L' | 'M' | 'Q' | 'H';
}) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(value, {
      width: size * 2,
      margin: 1,
      errorCorrectionLevel: errorCorrection,
      color: { dark: '#000000', light: '#ffffff' },
    })
      .then((url) => !cancelled && setSrc(url))
      .catch(() => !cancelled && setSrc(null));
    return () => {
      cancelled = true;
    };
  }, [value, size, errorCorrection]);

  return (
    <div
      className={cn('rounded-lg bg-white p-2', className)}
      style={{ width: size + 16, height: size + 16 }}
    >
      {src ? (
        <img src={src} alt={alt} width={size} height={size} />
      ) : (
        <div className="animate-pulse bg-muted" style={{ width: size, height: size }} />
      )}
    </div>
  );
}
