'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft,
  Barcode,
  Download,
  ImagePlus,
  Maximize,
  QrCode,
  Redo2,
  Save,
  Shapes,
  SignatureIcon,
  Type,
  Undo2,
  UserSquare,
  ZoomIn,
  ZoomOut,
  Database,
  Sparkles,
} from 'lucide-react';
import {
  CARD_ORIENTATIONS,
  PERSON_CATEGORY_VALUES,
  cardTemplateSchema,
  createEmptyDesign,
  DYNAMIC_FIELD_VALUES,
  type DesignDocument,
  type DesignLayer,
  type DesignLayerType,
  type PersonCategory,
} from '@670pass/shared';
import { SAMPLE_VALUES } from './model';
import { Alert, Badge, Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Label, NativeSelect } from '@/components/ui/form-controls';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tip } from '@/components/ui/tooltip';
import { ErrorState, LoadingBlock, useEnumLabel } from '@/components/shared/common';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/forms';
import type { TemplateDto } from '@/lib/types';
import { cn, downloadBlob } from '@/lib/utils';
import type { CardCanvasHandle, CardRenderData } from './card-canvas';
import { LazyCardCanvas, parseDesign } from './card-preview';
import { LayersPanel, PageProperties, PropertiesPanel } from './editor-panels';
import {
  BASE_PX_PER_MM,
  createLayer,
  duplicateLayer,
  emptyEditorState,
  geometryFor,
  moveLayerOrder,
  reflowForOrientation,
  removeLayer,
  snapMm,
  updateLayer,
  type DesignSide,
  type EditorState,
} from './model';
import { useHistory } from './use-history';

const MIN_SCALE = 3;
const MAX_SCALE = 20;

function toState(dto: TemplateDto): EditorState {
  return {
    name: dto.name,
    category: dto.category,
    orientation: dto.orientation,
    isDefault: dto.isDefault,
    isActive: dto.isActive,
    front: parseDesign(dto.frontDesign),
    back: parseDesign(dto.backDesign),
    uv: dto.uvOverlay ? parseDesign(dto.uvOverlay) : null,
  };
}

const docOf = (s: EditorState, side: DesignSide): DesignDocument | null =>
  side === 'front' ? s.front : side === 'back' ? s.back : s.uv;
const withDoc = (s: EditorState, side: DesignSide, doc: DesignDocument): EditorState =>
  side === 'front'
    ? { ...s, front: doc }
    : side === 'back'
      ? { ...s, back: doc }
      : { ...s, uv: doc };

const ADD_BUTTONS: Array<{
  type: DesignLayerType;
  icon: typeof Type;
  label: 'addText' | 'addImage' | 'addPhoto' | 'addSignature' | 'addQr' | 'addBarcode' | 'addShape';
}> = [
  { type: 'text', icon: Type, label: 'addText' },
  { type: 'photo', icon: UserSquare, label: 'addPhoto' },
  { type: 'signature', icon: SignatureIcon, label: 'addSignature' },
  { type: 'qr', icon: QrCode, label: 'addQr' },
  { type: 'barcode', icon: Barcode, label: 'addBarcode' },
  { type: 'shape', icon: Shapes, label: 'addShape' },
];

export function DesignerEditor({ templateId }: { templateId: string }) {
  const isNew = templateId === 'new';
  const t = useTranslations();
  const locale = useLocale() as keyof typeof SAMPLE_VALUES;
  const router = useRouter();
  const queryClient = useQueryClient();
  const enumLabel = useEnumLabel();

  const history = useHistory<EditorState>(emptyEditorState);
  const { state, update } = history;
  const [side, setSide] = useState<DesignSide>('front');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [scale, setScale] = useState(9);
  const [snap, setSnap] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  const [showRulers, setShowRulers] = useState(true);
  const [showSafe, setShowSafe] = useState(true);
  const [showBleed, setShowBleed] = useState(true);
  const [sample, setSample] = useState(true);
  const [savedJson, setSavedJson] = useState(() => JSON.stringify(emptyEditorState()));
  const [error, setError] = useState<string | null>(null);
  const canvasRef = useRef<CardCanvasHandle>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const query = useQuery({
    queryKey: ['template', templateId],
    queryFn: () => api.get<TemplateDto>(`/templates/${templateId}`),
    enabled: !isNew,
  });

  // load / reload when the server copy changes
  const loadedVersion = useRef<string | null>(null);
  useEffect(() => {
    if (!query.data) return;
    const key = `${query.data.id}:${query.data.updatedAt}`;
    if (loadedVersion.current === key) return;
    loadedVersion.current = key;
    const next = toState(query.data);
    history.reset(next);
    setSavedJson(JSON.stringify(next));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data]);

  const geometry = useMemo(() => geometryFor(state.orientation), [state.orientation]);
  const doc = docOf(state, side);
  const dirty = JSON.stringify(state) !== savedJson;

  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  const fit = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const avail = el.clientWidth - 48 - (showRulers ? 22 : 0);
    setScale(Math.min(MAX_SCALE, Math.max(MIN_SCALE, avail / geometry.bleed.widthMm)));
  }, [geometry.bleed.widthMm, showRulers]);
  useEffect(() => {
    const id = requestAnimationFrame(fit);
    return () => cancelAnimationFrame(id);
  }, [fit, state.orientation]);

  // ── mutations on the current side ──
  const mutateDoc = useCallback(
    (fn: (d: DesignDocument) => DesignDocument, coalesce?: string) =>
      update(
        (s) => {
          const current = docOf(s, side);
          return current ? withDoc(s, side, fn(current)) : s;
        },
        { coalesce },
      ),
    [side, update],
  );

  const patchLayer = useCallback(
    (id: string, patch: Partial<DesignLayer>, coalesce?: string) =>
      mutateDoc((d) => updateLayer(d, id, patch), coalesce),
    [mutateDoc],
  );

  const addLayer = (
    type: DesignLayerType,
    options?: { text?: string; assetKey?: string; name?: string },
  ) => {
    if (!doc) return;
    const layer = createLayer(type, geometry, options);
    mutateDoc((d) => ({ ...d, layers: [...d.layers, layer] }));
    setSelectedId(layer.id);
  };

  const deleteLayer = (id: string) => {
    mutateDoc((d) => removeLayer(d, id));
    setSelectedId((cur) => (cur === id ? null : cur));
  };
  const copyLayer = (id: string) => {
    if (!doc) return;
    const { doc: next, newId } = duplicateLayer(doc, id);
    mutateDoc(() => next);
    if (newId) setSelectedId(newId);
  };

  const uploadAsset = async (file: File): Promise<string | null> => {
    try {
      const form = new FormData();
      form.append('file', file);
      const { key } = await api.upload<{ key: string }>('POST', '/templates/assets', form);
      return key;
    } catch (e) {
      toast.error(errorMessage(e, t('common.error')));
      return null;
    }
  };

  const selected = doc?.layers.find((l) => l.id === selectedId) ?? null;

  // ── keyboard shortcuts ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      )
        return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) history.redo();
        else history.undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        history.redo();
        return;
      }
      if (!selected) return;
      if (mod && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        copyLayer(selected.id);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteLayer(selected.id);
      } else if (e.key === 'Escape') {
        setSelectedId(null);
      } else if (e.key.startsWith('Arrow') && !selected.locked) {
        e.preventDefault();
        const step = e.shiftKey ? 5 : snap ? 1 : 0.5;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        patchLayer(
          selected.id,
          { xMm: snapMm(selected.xMm + dx, false), yMm: snapMm(selected.yMm + dy, false) },
          `nudge-${selected.id}`,
        );
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, snap, history, doc, side]);

  const changeOrientation = (orientation: EditorState['orientation']) => {
    if (orientation === state.orientation) return;
    update((s) => ({
      ...s,
      orientation,
      front: reflowForOrientation(s.front, s.orientation, orientation),
      back: reflowForOrientation(s.back, s.orientation, orientation),
      uv: s.uv ? reflowForOrientation(s.uv, s.orientation, orientation) : null,
    }));
  };

  const save = useMutation({
    mutationFn: async () => {
      const payload = {
        name: state.name.trim(),
        category: state.category,
        orientation: state.orientation,
        frontDesign: state.front,
        backDesign: state.back,
        uvOverlay: state.uv,
        isDefault: state.isDefault,
        isActive: state.isActive,
      };
      const parsed = cardTemplateSchema.safeParse(payload);
      if (!parsed.success) {
        const first = parsed.error.issues[0];
        const key = first?.message ?? 'validation.invalidValue';
        throw new Error(t.has(key as never) ? t(key as never) : key);
      }
      return isNew
        ? api.post<TemplateDto>('/templates', parsed.data)
        : api.patch<TemplateDto>(`/templates/${templateId}`, parsed.data);
    },
    onSuccess: (dto) => {
      setError(null);
      setSavedJson(JSON.stringify(toState(dto)));
      loadedVersion.current = `${dto.id}:${dto.updatedAt}`;
      void queryClient.invalidateQueries({ queryKey: ['templates'] });
      queryClient.setQueryData(['template', dto.id], dto);
      toast.success(t('designer.templateSaved'));
      if (isNew) router.replace(`/designer/${dto.id}`);
    },
    onError: (e) => setError(errorMessage(e, t('common.error'))),
  });

  const exportPng = () => {
    const url = canvasRef.current?.exportPng();
    if (!url) return;
    fetch(url)
      .then((r) => r.blob())
      .then((blob) =>
        downloadBlob(blob, `${(state.name || 'card').replace(/[^\w.-]+/g, '_')}-${side}.png`),
      );
  };

  const renderData: CardRenderData = useMemo(
    () => ({
      values: SAMPLE_VALUES[locale] ?? SAMPLE_VALUES.en,
      photoPath: null,
      signaturePath: null,
      qrContent: 'https://670pass.example/verify/SAMPLE-0001',
      rawTokens: !sample,
    }),
    [locale, sample],
  );

  if (!isNew && query.isPending) return <LoadingBlock />;
  if (!isNew && query.isError)
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;

  return (
    <div className="-m-4 flex min-h-[calc(100dvh-4rem)] flex-col sm:-m-6 lg:-m-8">
      {/* toolbar */}
      <div className="no-print sticky top-16 z-20 flex flex-wrap items-center gap-2 border-b bg-card/95 px-4 py-2 backdrop-blur">
        <Button asChild variant="ghost" size="icon-sm" aria-label={t('designer.templates')}>
          <Link href="/designer">
            <ArrowLeft className="rtl:rotate-180" />
          </Link>
        </Button>
        <Input
          value={state.name}
          onChange={(e) => update((s) => ({ ...s, name: e.target.value }), { coalesce: 'name' })}
          placeholder={t('designer.templateName')}
          aria-label={t('designer.templateName')}
          className="h-8 w-52"
        />
        <NativeSelect
          value={state.category ?? ''}
          onChange={(e) =>
            update((s) => ({ ...s, category: (e.target.value || null) as PersonCategory | null }))
          }
          className="h-8 w-48 text-xs"
          aria-label={t('designer.category')}
        >
          <option value="">{t('designer.allCategories')}</option>
          {PERSON_CATEGORY_VALUES.map((c) => (
            <option key={c} value={c}>
              {enumLabel('personCategory', c)}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          value={state.orientation}
          onChange={(e) => changeOrientation(e.target.value as EditorState['orientation'])}
          className="h-8 w-36 text-xs"
          aria-label={t('designer.orientation')}
        >
          {CARD_ORIENTATIONS.map((o) => (
            <option key={o} value={o}>
              {enumLabel('orientation', o)}
            </option>
          ))}
        </NativeSelect>

        <span className="mx-1 h-6 w-px bg-border" />
        <Tip label={t('designer.undo')}>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={history.undo}
            disabled={!history.canUndo}
            aria-label={t('designer.undo')}
          >
            <Undo2 />
          </Button>
        </Tip>
        <Tip label={t('designer.redo')}>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={history.redo}
            disabled={!history.canRedo}
            aria-label={t('designer.redo')}
          >
            <Redo2 />
          </Button>
        </Tip>
        <span className="mx-1 h-6 w-px bg-border" />
        <Tip label={t('designer.zoom')}>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => setScale((s) => Math.max(MIN_SCALE, s / 1.2))}
            aria-label={`${t('designer.zoom')} −`}
          >
            <ZoomOut />
          </Button>
        </Tip>
        <span className="w-12 text-center text-xs text-muted-foreground tabular-nums">
          {Math.round((scale / BASE_PX_PER_MM) * 100)}%
        </span>
        <Tip label={t('designer.zoom')}>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => setScale((s) => Math.min(MAX_SCALE, s * 1.2))}
            aria-label={`${t('designer.zoom')} +`}
          >
            <ZoomIn />
          </Button>
        </Tip>
        <Tip label={t('designer.fit')}>
          <Button variant="ghost" size="icon-sm" onClick={fit} aria-label={t('designer.fit')}>
            <Maximize />
          </Button>
        </Tip>

        <div className="ms-auto flex items-center gap-2">
          {dirty && <Badge tone="warning">{t('designer.unsaved')}</Badge>}
          <Button variant="outline" size="sm" onClick={exportPng}>
            <Download /> {t('designer.exportPng')}
          </Button>
          <Button
            size="sm"
            onClick={() => save.mutate()}
            loading={save.isPending}
            disabled={!state.name.trim()}
          >
            <Save /> {t('designer.saveTemplate')}
          </Button>
        </div>
      </div>

      {error && (
        <Alert tone="danger" className="m-4 mb-0">
          {error}
        </Alert>
      )}

      <div className="grid flex-1 gap-0 lg:grid-cols-[15rem_minmax(0,1fr)_18rem]">
        {/* left: add + layers */}
        <aside className="no-print border-e bg-card lg:max-h-[calc(100dvh-8.5rem)] lg:overflow-y-auto">
          <div className="grid gap-1 border-b p-3">
            <p className="mb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
              {t('designer.addElement')}
            </p>
            <div className="grid grid-cols-2 gap-1.5">
              {ADD_BUTTONS.map(({ type, icon: Icon, label }) => (
                <Button
                  key={type}
                  variant="outline"
                  size="sm"
                  className="justify-start text-xs"
                  disabled={!doc}
                  onClick={() => addLayer(type)}
                >
                  <Icon /> <span className="truncate">{t(`designer.${label}`)}</span>
                </Button>
              ))}
              <label
                className={cn(
                  'inline-flex h-8 cursor-pointer items-center justify-start gap-2 rounded-md border bg-card px-3 text-xs font-medium shadow-xs hover:bg-accent',
                  !doc && 'pointer-events-none opacity-50',
                )}
              >
                <ImagePlus className="size-4" />{' '}
                <span className="truncate">{t('designer.addImage')}</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="sr-only"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    const key = await uploadAsset(file);
                    if (key) addLayer('image', { assetKey: key });
                  }}
                />
              </label>
            </div>
            <NativeSelect
              value=""
              disabled={!doc}
              className="mt-1 h-8 text-xs"
              aria-label={t('designer.addDynamicField')}
              onChange={(e) => {
                if (e.target.value)
                  addLayer('text', {
                    text: `{{${e.target.value}}}`,
                    name: t(
                      `enums.dynamicField.${e.target.value as (typeof DYNAMIC_FIELD_VALUES)[number]}`,
                    ),
                  });
              }}
            >
              <option value="">{t('designer.addDynamicField')}…</option>
              {DYNAMIC_FIELD_VALUES.map((f) => (
                <option key={f} value={f}>
                  {t(`enums.dynamicField.${f}`)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <p className="px-3 pt-3 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
            {t('designer.layers')}
          </p>
          {doc && (
            <LayersPanel
              doc={doc}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onPatch={(id, patch) => patchLayer(id, patch)}
              onMove={(id, dir) => mutateDoc((d) => moveLayerOrder(d, id, dir))}
              onDuplicate={copyLayer}
              onDelete={deleteLayer}
            />
          )}
        </aside>

        {/* centre: canvas */}
        <section className="min-w-0 bg-muted/50">
          <div className="no-print flex flex-wrap items-center gap-3 border-b bg-card px-4 py-2">
            <Tabs
              value={side}
              onValueChange={(v) => {
                setSide(v as DesignSide);
                setSelectedId(null);
              }}
            >
              <TabsList>
                <TabsTrigger value="front">{t('designer.frontSide')}</TabsTrigger>
                <TabsTrigger value="back">{t('designer.backSide')}</TabsTrigger>
                <TabsTrigger value="uv">
                  <Sparkles className="size-3.5" /> UV
                </TabsTrigger>
              </TabsList>
            </Tabs>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              <Toggle
                id="tg-snap"
                label={t('designer.snapToGrid')}
                checked={snap}
                onChange={setSnap}
              />
              <Toggle
                id="tg-grid"
                label={t('designer.grid')}
                checked={showGrid}
                onChange={setShowGrid}
              />
              <Toggle
                id="tg-rulers"
                label={t('designer.rulers')}
                checked={showRulers}
                onChange={setShowRulers}
              />
              <Toggle
                id="tg-safe"
                label={t('designer.safeZone')}
                checked={showSafe}
                onChange={setShowSafe}
              />
              <Toggle
                id="tg-bleed"
                label={t('designer.bleed')}
                checked={showBleed}
                onChange={setShowBleed}
              />
              <Toggle
                id="tg-sample"
                label={t('designer.sampleData')}
                checked={sample}
                onChange={setSample}
              />
            </div>
          </div>

          <div
            ref={scroller}
            className="overflow-auto p-6 lg:max-h-[calc(100dvh-11.5rem)]"
            onMouseDown={(e) => e.target === e.currentTarget && setSelectedId(null)}
          >
            {doc ? (
              <div
                className="mx-auto w-fit shadow-lg"
                style={{ background: side === 'uv' ? '#0e0a1f' : undefined }}
              >
                <LazyCardCanvas
                  handleRef={canvasRef}
                  doc={doc}
                  geometry={geometry}
                  scale={scale}
                  data={renderData}
                  mode="edit"
                  uv={side === 'uv'}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                  onChange={(id, patch, coalesce) => patchLayer(id, patch, coalesce)}
                  showGrid={showGrid}
                  showSafe={showSafe}
                  showBleed={showBleed}
                  showRulers={showRulers}
                  snap={snap}
                />
              </div>
            ) : (
              <Card className="mx-auto max-w-md">
                <CardContent className="grid gap-3 p-6 text-center">
                  <Sparkles className="mx-auto size-8 text-primary" />
                  <p className="font-medium">{t('designer.uvLayer')}</p>
                  <p className="text-sm text-muted-foreground">{t('designer.uvHint')}</p>
                  <Button
                    className="mx-auto"
                    onClick={() => update((s) => ({ ...s, uv: createEmptyDesign() }))}
                  >
                    {t('designer.uvEnable')}
                  </Button>
                </CardContent>
              </Card>
            )}
          </div>
        </section>

        {/* right: properties */}
        <aside className="no-print border-s bg-card lg:max-h-[calc(100dvh-8.5rem)] lg:overflow-y-auto">
          <p className="border-b px-3 py-2.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
            {t('designer.properties')}
          </p>
          {selected ? (
            <PropertiesPanel
              layer={selected}
              geometry={geometry}
              onPatch={(patch, coalesce) => patchLayer(selected.id, patch, coalesce)}
              onUploadAsset={uploadAsset}
            />
          ) : doc ? (
            <PageProperties
              doc={doc}
              onColor={(color) =>
                mutateDoc((d) => ({ ...d, background: { ...d.background, color } }), 'bg-color')
              }
              onImage={async (file) => {
                const key = await uploadAsset(file);
                if (key)
                  mutateDoc((d) => ({ ...d, background: { ...d.background, imageKey: key } }));
              }}
              onClearImage={() =>
                mutateDoc((d) => ({ ...d, background: { ...d.background, imageKey: null } }))
              }
            />
          ) : null}

          <div className="grid gap-2 border-t p-3">
            <div className="flex items-center gap-2">
              <Checkbox
                id="tpl-default"
                checked={state.isDefault}
                onCheckedChange={(v) => update((s) => ({ ...s, isDefault: v === true }))}
              />
              <Label htmlFor="tpl-default" className="text-xs font-normal">
                {t('designer.setDefault')}
              </Label>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="tpl-active"
                checked={state.isActive}
                onCheckedChange={(v) => update((s) => ({ ...s, isActive: v === true }))}
              />
              <Label htmlFor="tpl-active" className="text-xs font-normal">
                {t('designer.active')}
              </Label>
            </div>
            {side === 'uv' && state.uv && (
              <Button
                variant="ghost"
                size="sm"
                className="justify-start text-destructive"
                onClick={() => {
                  update((s) => ({ ...s, uv: null }));
                  setSelectedId(null);
                }}
              >
                {t('designer.uvRemove')}
              </Button>
            )}
            <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <Database className="size-3" /> {geometry.trim.widthMm} × {geometry.trim.heightMm} mm
              · {geometry.trim.widthPx} × {geometry.trim.heightPx} px @ {geometry.dpi} DPI
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}

function Toggle({
  id,
  label,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <Label htmlFor={id} className="text-xs font-normal">
        {label}
      </Label>
    </div>
  );
}
