'use client';

import { useRef } from 'react';
import { useTranslations } from 'next-intl';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Eye,
  EyeOff,
  ImageIcon,
  Lock,
  LockOpen,
  Trash2,
  Upload,
} from 'lucide-react';
import { DYNAMIC_FIELD_VALUES, type DesignDocument, type DesignLayer } from '@670pass/shared';
import { Button } from '@/components/ui/button';
import {
  Checkbox,
  Field,
  Input,
  Label,
  NativeSelect,
  Textarea,
} from '@/components/ui/form-controls';
import { Tip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { FONT_FAMILIES, isOutsideSafeZone, type CardGeometry } from './model';

// ───────────────────────── small inputs ─────────────────────────

function NumberField({
  label,
  value,
  onChange,
  step = 0.1,
  min,
  max,
  suffix,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
  suffix?: string;
}) {
  return (
    <label className="grid gap-1 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <span className="relative">
        <Input
          type="number"
          value={Number.isFinite(value) ? value : ''}
          step={step}
          min={min}
          max={max}
          className="h-8 pe-7 text-xs tabular-nums"
          onChange={(e) => {
            const v = e.target.valueAsNumber;
            if (Number.isFinite(v)) onChange(v);
          }}
        />
        {suffix && (
          <span className="pointer-events-none absolute end-2 top-2 text-[10px] text-muted-foreground">
            {suffix}
          </span>
        )}
      </span>
    </label>
  );
}

export function ColorField({
  label,
  value,
  onChange,
  allowEmpty,
}: {
  label: string;
  value: string | null | undefined;
  onChange: (v: string | null) => void;
  allowEmpty?: boolean;
}) {
  const hex = value && /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#000000';
  return (
    <div className="grid gap-1 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <div className="flex items-center gap-1.5">
        <input
          type="color"
          value={hex}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="size-8 shrink-0 cursor-pointer rounded border bg-card p-0.5"
          aria-label={label}
        />
        <Input
          value={value ?? ''}
          placeholder={allowEmpty ? '—' : '#000000'}
          className="h-8 font-mono text-xs uppercase"
          onChange={(e) => {
            const v = e.target.value.trim();
            if (v === '' && allowEmpty) onChange(null);
            else if (/^#[0-9a-fA-F]{6}$/.test(v)) onChange(v.toUpperCase());
          }}
        />
        {allowEmpty && value && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => onChange(null)}
            aria-label="Clear"
          >
            ×
          </Button>
        )}
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-3 border-b p-3 last:border-0">
      <h3 className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
        {title}
      </h3>
      {children}
    </section>
  );
}

// ───────────────────────── layers panel ─────────────────────────

export function LayersPanel({
  doc,
  selectedId,
  onSelect,
  onPatch,
  onMove,
  onDuplicate,
  onDelete,
}: {
  doc: DesignDocument;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onPatch: (id: string, patch: Partial<DesignLayer>) => void;
  onMove: (id: string, direction: 1 | -1) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const t = useTranslations();
  // top of the list = front-most layer
  const ordered = [...doc.layers].reverse();
  return (
    <div className="grid gap-1 p-2">
      {ordered.length === 0 && (
        <p className="p-3 text-center text-xs text-muted-foreground">{t('common.noData')}</p>
      )}
      {ordered.map((layer) => (
        <div
          key={layer.id}
          className={cn(
            'group flex items-center gap-1 rounded-md border border-transparent px-1.5 py-1 text-sm',
            layer.id === selectedId ? 'border-primary/40 bg-primary/10' : 'hover:bg-accent',
          )}
        >
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-start"
            onClick={() => onSelect(layer.id)}
          >
            <span
              className={cn(
                'block truncate text-xs font-medium',
                !layer.visible && 'text-muted-foreground line-through',
              )}
            >
              {layer.name ||
                (layer.type === 'text'
                  ? layer.text.slice(0, 24) || t('enums.layerType.text')
                  : t(`enums.layerType.${layer.type}`))}
            </span>
            <span className="block text-[10px] text-muted-foreground">
              {t(`enums.layerType.${layer.type}`)}
            </span>
          </button>
          <Tip label={layer.visible ? t('designer.hide') : t('designer.show')}>
            <Button
              variant="ghost"
              size="icon-sm"
              className="size-6"
              onClick={() => onPatch(layer.id, { visible: !layer.visible })}
              aria-label={layer.visible ? t('designer.hide') : t('designer.show')}
            >
              {layer.visible ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
            </Button>
          </Tip>
          <Tip label={t('designer.lock')}>
            <Button
              variant="ghost"
              size="icon-sm"
              className="size-6"
              onClick={() => onPatch(layer.id, { locked: !layer.locked })}
              aria-label={t('designer.lock')}
              aria-pressed={layer.locked}
            >
              {layer.locked ? (
                <Lock className="size-3.5" />
              ) : (
                <LockOpen className="size-3.5 opacity-50" />
              )}
            </Button>
          </Tip>
          {layer.id === selectedId && (
            <>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-6"
                onClick={() => onMove(layer.id, 1)}
                aria-label={t('designer.bringForward')}
              >
                <ArrowUp className="size-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-6"
                onClick={() => onMove(layer.id, -1)}
                aria-label={t('designer.sendBackward')}
              >
                <ArrowDown className="size-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-6"
                onClick={() => onDuplicate(layer.id)}
                aria-label={t('designer.duplicate')}
              >
                <Copy className="size-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-6 text-destructive"
                onClick={() => onDelete(layer.id)}
                aria-label={t('common.delete')}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </>
          )}
        </div>
      ))}
    </div>
  );
}

// ───────────────────────── properties panel ─────────────────────────

export function PropertiesPanel({
  layer,
  geometry,
  onPatch,
  onUploadAsset,
}: {
  layer: DesignLayer;
  geometry: CardGeometry;
  onPatch: (patch: Partial<DesignLayer>, coalesce: string) => void;
  onUploadAsset: (file: File) => Promise<string | null>;
}) {
  const t = useTranslations();
  const fileRef = useRef<HTMLInputElement>(null);
  const patch = <K extends string>(key: K, value: unknown) =>
    onPatch({ [key]: value } as Partial<DesignLayer>, `prop-${layer.id}-${key}`);
  const outside = isOutsideSafeZone(layer, geometry);

  return (
    <div>
      {outside && (
        <p className="m-3 mb-0 rounded-md border border-warning/40 bg-warning/10 p-2 text-xs text-warning">
          {t('designer.outsideSafeZone')}
        </p>
      )}

      <Section title={t('designer.position')}>
        <div className="grid grid-cols-2 gap-2">
          <NumberField label="X" suffix="mm" value={layer.xMm} onChange={(v) => patch('xMm', v)} />
          <NumberField label="Y" suffix="mm" value={layer.yMm} onChange={(v) => patch('yMm', v)} />
          <NumberField
            label={t('designer.width')}
            suffix="mm"
            value={layer.widthMm}
            min={0.5}
            onChange={(v) => v > 0 && patch('widthMm', v)}
          />
          <NumberField
            label={t('designer.height')}
            suffix="mm"
            value={layer.heightMm}
            min={0.5}
            onChange={(v) => v > 0 && patch('heightMm', v)}
          />
          <NumberField
            label={t('designer.rotation')}
            suffix="°"
            step={1}
            min={-360}
            max={360}
            value={layer.rotation}
            onChange={(v) => patch('rotation', v)}
          />
          <NumberField
            label={t('designer.opacity')}
            suffix="%"
            step={5}
            min={0}
            max={100}
            value={Math.round(layer.opacity * 100)}
            onChange={(v) => patch('opacity', Math.min(1, Math.max(0, v / 100)))}
          />
        </div>
        <Field label={t('common.name')} htmlFor="lp-name">
          <Input
            id="lp-name"
            className="h-8 text-xs"
            value={layer.name ?? ''}
            onChange={(e) => patch('name', e.target.value || undefined)}
          />
        </Field>
      </Section>

      {layer.type === 'text' && (
        <Section title={t('enums.layerType.text')}>
          <Field label={t('designer.text')} htmlFor="lp-text">
            <Textarea
              id="lp-text"
              rows={2}
              className="min-h-14 text-xs"
              value={layer.text}
              onChange={(e) => patch('text', e.target.value)}
            />
          </Field>
          <Field label={t('designer.insertField')}>
            <NativeSelect
              className="h-8 text-xs"
              value=""
              onChange={(e) => {
                if (e.target.value) patch('text', `${layer.text}{{${e.target.value}}}`);
              }}
              aria-label={t('designer.insertField')}
            >
              <option value="">{t('designer.addDynamicField')}…</option>
              {DYNAMIC_FIELD_VALUES.map((f) => (
                <option key={f} value={f}>
                  {t(`enums.dynamicField.${f}`)}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label={t('designer.font')} htmlFor="lp-font">
              <NativeSelect
                id="lp-font"
                className="h-8 text-xs"
                value={layer.fontFamily}
                onChange={(e) => patch('fontFamily', e.target.value)}
              >
                {[...new Set([layer.fontFamily, ...FONT_FAMILIES])].map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <NumberField
              label={t('designer.fontSize')}
              step={0.5}
              min={3}
              max={120}
              value={layer.fontSizePt}
              onChange={(v) => patch('fontSizePt', Math.min(120, Math.max(3, v)))}
            />
            <Field label={t('designer.fontWeight')} htmlFor="lp-weight">
              <NativeSelect
                id="lp-weight"
                className="h-8 text-xs"
                value={layer.fontWeight}
                onChange={(e) => patch('fontWeight', Number(e.target.value))}
              >
                <option value={400}>400</option>
                <option value={500}>500</option>
                <option value={600}>600</option>
                <option value={700}>700</option>
              </NativeSelect>
            </Field>
            <NumberField
              label={t('designer.letterSpacing')}
              step={0.1}
              value={layer.letterSpacingPt}
              onChange={(v) => patch('letterSpacingPt', v)}
            />
            <Field label={t('designer.align')} htmlFor="lp-align">
              <NativeSelect
                id="lp-align"
                className="h-8 text-xs"
                value={layer.align}
                onChange={(e) => patch('align', e.target.value)}
              >
                <option value="left">{t('designer.alignLeft')}</option>
                <option value="center">{t('designer.alignCenter')}</option>
                <option value="right">{t('designer.alignRight')}</option>
              </NativeSelect>
            </Field>
            <Field label={t('designer.verticalAlign')} htmlFor="lp-valign">
              <NativeSelect
                id="lp-valign"
                className="h-8 text-xs"
                value={layer.verticalAlign}
                onChange={(e) => patch('verticalAlign', e.target.value)}
              >
                <option value="top">{t('designer.alignTop')}</option>
                <option value="middle">{t('designer.alignMiddle')}</option>
                <option value="bottom">{t('designer.alignBottom')}</option>
              </NativeSelect>
            </Field>
          </div>
          <ColorField
            label={t('designer.color')}
            value={layer.color}
            onChange={(v) => v && patch('color', v)}
          />
          <div className="grid gap-2">
            <CheckRow
              id="lp-italic"
              label={t('designer.italic')}
              checked={layer.italic}
              onChange={(v) => patch('italic', v)}
            />
            <CheckRow
              id="lp-upper"
              label={t('designer.uppercase')}
              checked={layer.uppercase}
              onChange={(v) => patch('uppercase', v)}
            />
            <CheckRow
              id="lp-shrink"
              label={t('designer.autoShrink')}
              checked={layer.autoShrink}
              onChange={(v) => patch('autoShrink', v)}
            />
          </div>
        </Section>
      )}

      {layer.type === 'image' && (
        <Section title={t('enums.layerType.image')}>
          <Field label={t('designer.fit')} htmlFor="lp-fit">
            <NativeSelect
              id="lp-fit"
              className="h-8 text-xs"
              value={layer.fit}
              onChange={(e) => patch('fit', e.target.value)}
            >
              <option value="contain">{t('designer.fitContain')}</option>
              <option value="cover">{t('designer.fitCover')}</option>
              <option value="stretch">{t('designer.fitStretch')}</option>
            </NativeSelect>
          </Field>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="sr-only"
            aria-label={t('designer.addImage')}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              const key = await onUploadAsset(file);
              if (key) patch('assetKey', key);
            }}
          />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()}>
              <Upload /> {t('designer.replaceImage')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => patch('assetKey', 'branding/logo.png')}
            >
              <ImageIcon /> {t('settings.logo')}
            </Button>
          </div>
        </Section>
      )}

      {layer.type === 'photo' && (
        <Section title={t('enums.layerType.photo')}>
          <div className="grid grid-cols-2 gap-2">
            <Field label={t('designer.shape')} htmlFor="lp-pshape">
              <NativeSelect
                id="lp-pshape"
                className="h-8 text-xs"
                value={layer.shape}
                onChange={(e) => patch('shape', e.target.value)}
              >
                <option value="rounded-rect">{t('designer.shapeRoundedRect')}</option>
                <option value="rect">{t('designer.shapeRect')}</option>
                <option value="circle">{t('designer.shapeCircle')}</option>
              </NativeSelect>
            </Field>
            <NumberField
              label={t('designer.cornerRadius')}
              suffix="mm"
              min={0}
              value={layer.cornerRadiusMm}
              onChange={(v) => patch('cornerRadiusMm', Math.max(0, v))}
            />
            <NumberField
              label={t('designer.borderWidth')}
              suffix="mm"
              min={0}
              value={layer.borderWidthMm}
              onChange={(v) => patch('borderWidthMm', Math.max(0, v))}
            />
          </div>
          <ColorField
            label={t('designer.borderColor')}
            value={layer.borderColor}
            allowEmpty
            onChange={(v) => patch('borderColor', v ?? undefined)}
          />
        </Section>
      )}

      {layer.type === 'signature' && (
        <Section title={t('enums.layerType.signature')}>
          <ColorField
            label={t('designer.borderColor')}
            value={layer.borderColor}
            allowEmpty
            onChange={(v) => patch('borderColor', v ?? undefined)}
          />
        </Section>
      )}

      {layer.type === 'qr' && (
        <Section title={t('enums.layerType.qr')}>
          <div className="grid grid-cols-2 gap-2">
            <Field label={t('designer.errorCorrection')} htmlFor="lp-ec">
              <NativeSelect
                id="lp-ec"
                className="h-8 text-xs"
                value={layer.errorCorrection}
                onChange={(e) => patch('errorCorrection', e.target.value)}
              >
                {['L', 'M', 'Q', 'H'].map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <NumberField
              label={t('designer.quietZone')}
              step={1}
              min={0}
              max={8}
              value={layer.quietZoneModules}
              onChange={(v) => patch('quietZoneModules', Math.min(8, Math.max(0, Math.round(v))))}
            />
          </div>
          <ColorField
            label={t('designer.foreground')}
            value={layer.foreground}
            onChange={(v) => v && patch('foreground', v)}
          />
          <ColorField
            label={t('designer.background')}
            value={layer.background}
            onChange={(v) => v && patch('background', v)}
          />
        </Section>
      )}

      {layer.type === 'barcode' && (
        <Section title={t('enums.layerType.barcode')}>
          <Field label={t('designer.barcodeValue')} htmlFor="lp-bv">
            <Input
              id="lp-bv"
              className="h-8 font-mono text-xs"
              value={layer.value}
              onChange={(e) => e.target.value && patch('value', e.target.value)}
            />
          </Field>
          <ColorField
            label={t('designer.color')}
            value={layer.color}
            onChange={(v) => v && patch('color', v)}
          />
          <CheckRow
            id="lp-showtext"
            label={t('designer.showText')}
            checked={layer.showText}
            onChange={(v) => patch('showText', v)}
          />
        </Section>
      )}

      {layer.type === 'shape' && (
        <Section title={t('enums.layerType.shape')}>
          <div className="grid grid-cols-2 gap-2">
            <Field label={t('designer.shape')} htmlFor="lp-sshape">
              <NativeSelect
                id="lp-sshape"
                className="h-8 text-xs"
                value={layer.shape}
                onChange={(e) => patch('shape', e.target.value)}
              >
                <option value="rect">{t('designer.shapeRect')}</option>
                <option value="rounded-rect">{t('designer.shapeRoundedRect')}</option>
                <option value="ellipse">{t('designer.shapeCircle')}</option>
                <option value="line">{t('designer.shapeLine')}</option>
              </NativeSelect>
            </Field>
            <NumberField
              label={t('designer.cornerRadius')}
              suffix="mm"
              min={0}
              value={layer.cornerRadiusMm}
              onChange={(v) => patch('cornerRadiusMm', Math.max(0, v))}
            />
            <NumberField
              label={t('designer.borderWidth')}
              suffix="mm"
              min={0}
              value={layer.strokeWidthMm}
              onChange={(v) => patch('strokeWidthMm', Math.max(0, v))}
            />
          </div>
          <ColorField
            label={t('designer.fill')}
            value={layer.fill}
            allowEmpty
            onChange={(v) => patch('fill', v)}
          />
          <ColorField
            label={t('designer.stroke')}
            value={layer.stroke}
            allowEmpty
            onChange={(v) => patch('stroke', v)}
          />
        </Section>
      )}
    </div>
  );
}

function CheckRow({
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
    <div className="flex items-center gap-2">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <Label htmlFor={id} className="text-xs font-normal">
        {label}
      </Label>
    </div>
  );
}

// ───────────────────────── page properties ─────────────────────────

export function PageProperties({
  doc,
  onColor,
  onImage,
  onClearImage,
}: {
  doc: DesignDocument;
  onColor: (color: string) => void;
  onImage: (file: File) => void;
  onClearImage: () => void;
}) {
  const t = useTranslations();
  const fileRef = useRef<HTMLInputElement>(null);
  return (
    <Section title={t('designer.background')}>
      <ColorField
        label={t('designer.backgroundColor')}
        value={doc.background.color}
        onChange={(v) => v && onColor(v)}
      />
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="sr-only"
        aria-label={t('designer.backgroundImage')}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) onImage(file);
        }}
      />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()}>
          <Upload /> {t('designer.backgroundImage')}
        </Button>
        {doc.background.imageKey && (
          <Button size="sm" variant="ghost" onClick={onClearImage}>
            {t('designer.clearImage')}
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{t('designer.selectLayerHint')}</p>
    </Section>
  );
}
