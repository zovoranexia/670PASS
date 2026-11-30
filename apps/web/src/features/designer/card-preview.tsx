'use client';

import dynamic from 'next/dynamic';
import { useEffect, useMemo, useRef, useState, type Ref } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { FlipHorizontal2 } from 'lucide-react';
import {
  createEmptyDesign,
  designDocumentSchema,
  type CardOrientation,
  type DesignDocument,
} from '@670pass/shared';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import type { CardCanvasHandle, CardCanvasProps, CardRenderData } from './card-canvas';
import { SAMPLE_VALUES, geometryFor, type DesignSide } from './model';

type LazyProps = CardCanvasProps & { handleRef?: Ref<CardCanvasHandle> };

/** Konva needs the browser: the canvas is only ever loaded on the client. */
export const LazyCardCanvas = dynamic<LazyProps>(
  () =>
    import('./card-canvas').then(({ CardCanvas }) => {
      function Wrapper({ handleRef, ...rest }: LazyProps) {
        return <CardCanvas ref={handleRef} {...rest} />;
      }
      return Wrapper;
    }),
  { ssr: false, loading: () => <Skeleton className="aspect-[1.586] w-full" /> },
);

export function parseDesign(value: unknown): DesignDocument {
  const parsed = designDocumentSchema.safeParse(value);
  return parsed.success ? parsed.data : createEmptyDesign();
}

export interface PreviewTemplate {
  orientation: CardOrientation;
  frontDesign: unknown;
  backDesign: unknown;
  uvOverlay?: unknown;
}

/** Read-only card preview with a front / back (/ UV) switch, sized to its container. */
export function CardPreview({
  template,
  data,
  className,
  defaultSide = 'front',
  controls = true,
}: {
  template: PreviewTemplate;
  data: CardRenderData;
  className?: string;
  defaultSide?: DesignSide;
  controls?: boolean;
}) {
  const t = useTranslations();
  const [side, setSide] = useState<DesignSide>(defaultSide);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(340);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(120, Math.floor(entry.contentRect.width)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const geometry = useMemo(() => geometryFor(template.orientation, 0), [template.orientation]);
  const front = useMemo(() => parseDesign(template.frontDesign), [template.frontDesign]);
  const back = useMemo(() => parseDesign(template.backDesign), [template.backDesign]);
  const uv = useMemo(
    () => (template.uvOverlay ? parseDesign(template.uvOverlay) : null),
    [template.uvOverlay],
  );
  const doc = side === 'front' ? front : side === 'back' ? back : (uv ?? createEmptyDesign());
  const scale = width / geometry.trim.widthMm;

  return (
    <div className={cn('grid gap-2', className)}>
      <div
        ref={box}
        className="w-full overflow-hidden rounded-[3.5%] shadow-md ring-1 ring-black/10"
        style={{ maxWidth: template.orientation === 'PORTRAIT' ? 260 : undefined }}
      >
        <LazyCardCanvas
          doc={doc}
          geometry={geometry}
          scale={scale}
          data={data}
          mode="preview"
          uv={side === 'uv'}
        />
      </div>
      {controls && (
        <div className="flex flex-wrap items-center gap-1.5">
          {(['front', 'back'] as const).map((s) => (
            <Button
              key={s}
              size="sm"
              variant={side === s ? 'default' : 'outline'}
              onClick={() => setSide(s)}
            >
              {s === 'front' ? t('cards.front') : t('cards.back')}
            </Button>
          ))}
          {uv && (
            <Button
              size="sm"
              variant={side === 'uv' ? 'default' : 'outline'}
              onClick={() => setSide('uv')}
            >
              {t('designer.uvLayer')}
            </Button>
          )}
          <Button
            size="icon-sm"
            variant="ghost"
            onClick={() => setSide((s) => (s === 'front' ? 'back' : 'front'))}
            aria-label={t('cards.back')}
          >
            <FlipHorizontal2 />
          </Button>
        </div>
      )}
    </div>
  );
}

/** Convenience: sample-data render data in the active UI language. */
export function useSampleRenderData(overrides: Partial<CardRenderData> = {}): CardRenderData {
  const locale = useLocale() as keyof typeof SAMPLE_VALUES;
  return useMemo(
    () => ({
      values: SAMPLE_VALUES[locale] ?? SAMPLE_VALUES.en,
      photoPath: null,
      signaturePath: null,
      qrContent: 'https://670pass.example/verify/SAMPLE-0001',
      ...overrides,
    }),
    [locale, overrides],
  );
}
