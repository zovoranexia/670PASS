'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, Eraser, Undo2 } from 'lucide-react';
import { Alert } from '@/components/ui/card';
import { Button } from '@/components/ui/button';

type Point = { x: number; y: number; p: number };
type Stroke = Point[];

const CSS_WIDTH = 600;
const CSS_HEIGHT = 200;
const SCALE = 2; // export / backing-store resolution multiplier

/** Smooth ink: quadratic curves through stroke midpoints, width follows average pressure. */
function drawStroke(ctx: CanvasRenderingContext2D, stroke: Stroke) {
  const first = stroke[0];
  if (!first) return;
  const pressure = stroke.reduce((sum, p) => sum + p.p, 0) / stroke.length;
  const width = 1.6 + pressure * 1.8;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#0b1b20';
  ctx.fillStyle = '#0b1b20';
  ctx.lineWidth = width;
  if (stroke.length < 3) {
    // a tap: draw a dot
    ctx.beginPath();
    ctx.arc(first.x, first.y, width / 2 + 0.4, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(first.x, first.y);
  for (let i = 1; i < stroke.length - 1; i++) {
    const cur = stroke[i]!;
    const next = stroke[i + 1]!;
    ctx.quadraticCurveTo(cur.x, cur.y, (cur.x + next.x) / 2, (cur.y + next.y) / 2);
  }
  const last = stroke[stroke.length - 1]!;
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
}

/**
 * Pointer-based signature pad (mouse, touch, stylus with pressure). Exports a transparent PNG; the
 * API trims it to the ink and rejects blank signatures.
 */
export function SignaturePad({
  onUse,
  saving,
}: {
  onUse: (blob: Blob) => void | Promise<void>;
  saving?: boolean;
}) {
  const t = useTranslations('capture');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Stroke[]>([]);
  const current = useRef<Stroke | null>(null);
  const [count, setCount] = useState(0);
  const [empty, setEmpty] = useState(false);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    ctx.clearRect(0, 0, CSS_WIDTH, CSS_HEIGHT);
    for (const s of strokes.current) drawStroke(ctx, s);
    if (current.current) drawStroke(ctx, current.current);
  }, []);

  useEffect(() => redraw(), [redraw]);

  const pos = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * CSS_WIDTH,
      y: ((e.clientY - rect.top) / rect.height) * CSS_HEIGHT,
      p: e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5,
    };
  };

  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* capture is a nicety; drawing still works without it */
    }
    current.current = [pos(e)];
    setEmpty(false);
    redraw();
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!current.current) return;
    // coalesced events give smooth lines on fast strokes
    const coalesced = e.nativeEvent.getCoalescedEvents?.() ?? [];
    const events = coalesced.length > 0 ? coalesced : [e.nativeEvent];
    const rect = e.currentTarget.getBoundingClientRect();
    for (const ev of events) {
      current.current.push({
        x: ((ev.clientX - rect.left) / rect.width) * CSS_WIDTH,
        y: ((ev.clientY - rect.top) / rect.height) * CSS_HEIGHT,
        p: ev.pointerType === 'pen' && ev.pressure > 0 ? ev.pressure : 0.5,
      });
    }
    redraw();
  };
  const up = () => {
    if (!current.current) return;
    strokes.current.push(current.current);
    current.current = null;
    setCount(strokes.current.length);
    redraw();
  };

  const clear = () => {
    strokes.current = [];
    current.current = null;
    setCount(0);
    redraw();
  };
  const undo = () => {
    strokes.current.pop();
    setCount(strokes.current.length);
    redraw();
  };

  const use = async () => {
    if (strokes.current.length === 0) {
      setEmpty(true);
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (blob) {
      await onUse(blob);
      clear();
    }
  };

  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted-foreground">{t('signatureHint')}</p>
      <div className="relative max-w-xl overflow-hidden rounded-xl border bg-white">
        <canvas
          ref={canvasRef}
          width={CSS_WIDTH * SCALE}
          height={CSS_HEIGHT * SCALE}
          className="block w-full touch-none cursor-crosshair"
          style={{ aspectRatio: `${CSS_WIDTH}/${CSS_HEIGHT}` }}
          aria-label={t('signatureTitle')}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
        />
        <div
          className="pointer-events-none absolute inset-x-6 bottom-10 border-b border-dashed border-neutral-300"
          aria-hidden
        />
      </div>
      {empty && <Alert tone="warning">{t('signatureEmpty')}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void use()} loading={saving}>
          <Check /> {t('signatureSave')}
        </Button>
        <Button variant="outline" onClick={undo} disabled={count === 0 || saving}>
          <Undo2 /> {t('signatureUndo')}
        </Button>
        <Button variant="outline" onClick={clear} disabled={count === 0 || saving}>
          <Eraser /> {t('signatureClear')}
        </Button>
      </div>
    </div>
  );
}
