'use client';

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import type Konva from 'konva';
import {
  Ellipse,
  Group,
  Image as KImage,
  Layer,
  Line,
  Rect,
  Shape,
  Stage,
  Text,
  Transformer,
} from 'react-konva';
import {
  CR80,
  renderTemplateString,
  type DesignDocument,
  type DesignLayer,
  type DynamicFieldValues,
} from '@670pass/shared';
import { PT_TO_MM, snapMm, type CardGeometry } from './model';
import { assetPath, useApiImage, useBarcodeImage, useQrImage } from './use-images';
import { fitFontSize } from './text-fit';

export interface CardRenderData {
  values: DynamicFieldValues;
  /** API path to the holder's photo; null → silhouette placeholder */
  photoPath?: string | null;
  signaturePath?: string | null;
  qrContent: string;
  /** Show `{{tokens}}` literally instead of substituting sample / real values (editor option) */
  rawTokens?: boolean;
}

export interface CardCanvasHandle {
  /** PNG data URL of the trimmed card at the exact 300 DPI size (1011 × 638 or portrait) */
  exportPng: () => string | null;
}

export interface CardCanvasProps {
  doc: DesignDocument;
  geometry: CardGeometry;
  /** CSS pixels per millimetre */
  scale: number;
  data: CardRenderData;
  mode: 'edit' | 'preview';
  /** UV security layer preview: dark card, UV-ink colouring */
  uv?: boolean;
  selectedId?: string | null;
  onSelect?: (id: string | null) => void;
  onChange?: (id: string, patch: Partial<DesignLayer>, coalesce: string) => void;
  showGrid?: boolean;
  showSafe?: boolean;
  showBleed?: boolean;
  showRulers?: boolean;
  snap?: boolean;
}

const RULER = 22;
const UV_INK = '#b388ff';
const UV_BG = '#150f2b';

const round2 = (n: number) => Math.round(n * 100) / 100;

// ───────────────────────── layer renderers ─────────────────────────

interface LayerProps {
  layer: DesignLayer;
  scale: number;
  data: CardRenderData;
  uv: boolean;
}

function PhotoShape({
  layer,
  scale,
  data,
  uv,
}: LayerProps & { layer: Extract<DesignLayer, { type: 'photo' }> }) {
  const img = useApiImage(data.photoPath);
  const w = layer.widthMm * scale;
  const h = layer.heightMm * scale;
  const radius =
    layer.shape === 'circle'
      ? Math.min(w, h) / 2
      : layer.shape === 'rect'
        ? 0
        : layer.cornerRadiusMm * scale;

  const clip = (ctx: Konva.Context) => {
    ctx.beginPath();
    if (layer.shape === 'circle') ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    else if (radius > 0) {
      const r = Math.min(radius, w / 2, h / 2);
      ctx.moveTo(r, 0);
      ctx.arcTo(w, 0, w, h, r);
      ctx.arcTo(w, h, 0, h, r);
      ctx.arcTo(0, h, 0, 0, r);
      ctx.arcTo(0, 0, w, 0, r);
    } else ctx.rect(0, 0, w, h);
    ctx.closePath();
  };

  // object-fit: cover
  let crop: { x: number; y: number; width: number; height: number } | undefined;
  if (img) {
    const target = w / h;
    const source = img.width / img.height;
    crop =
      source > target
        ? {
            x: (img.width - img.height * target) / 2,
            y: 0,
            width: img.height * target,
            height: img.height,
          }
        : { x: 0, y: 0, width: img.width, height: img.width / target };
  }

  return (
    <Group clipFunc={clip} opacity={uv ? 0.9 : 1}>
      <Rect width={w} height={h} fill={uv ? UV_INK : '#d9e3e6'} opacity={uv ? 0.25 : 1} />
      {img ? (
        <KImage image={img} width={w} height={h} crop={crop} />
      ) : (
        <>
          <Ellipse
            x={w / 2}
            y={h * 0.38}
            radiusX={w * 0.2}
            radiusY={h * 0.17}
            fill={uv ? UV_INK : '#8ea3a9'}
          />
          <Ellipse
            x={w / 2}
            y={h * 0.95}
            radiusX={w * 0.38}
            radiusY={h * 0.32}
            fill={uv ? UV_INK : '#8ea3a9'}
          />
        </>
      )}
      {layer.borderWidthMm > 0 && layer.borderColor && (
        <Rect
          width={w}
          height={h}
          stroke={layer.borderColor}
          strokeWidth={layer.borderWidthMm * scale * 2}
        />
      )}
    </Group>
  );
}

function SignatureShape({
  layer,
  scale,
  data,
  uv,
}: LayerProps & { layer: Extract<DesignLayer, { type: 'signature' }> }) {
  const img = useApiImage(data.signaturePath);
  const w = layer.widthMm * scale;
  const h = layer.heightMm * scale;
  let fit = { x: 0, y: 0, width: w, height: h };
  if (img) {
    const r = Math.min(w / img.width, h / img.height);
    fit = {
      width: img.width * r,
      height: img.height * r,
      x: (w - img.width * r) / 2,
      y: (h - img.height * r) / 2,
    };
  }
  return (
    <Group>
      {layer.borderColor && (
        <Rect
          width={w}
          height={h}
          stroke={layer.borderColor}
          strokeWidth={Math.max(1, 0.2 * scale)}
        />
      )}
      {img ? (
        <KImage image={img} {...fit} opacity={uv ? 0.9 : 1} />
      ) : (
        <Line
          points={[
            w * 0.08,
            h * 0.65,
            w * 0.2,
            h * 0.3,
            w * 0.32,
            h * 0.7,
            w * 0.45,
            h * 0.35,
            w * 0.58,
            h * 0.7,
            w * 0.72,
            h * 0.4,
            w * 0.92,
            h * 0.62,
          ]}
          tension={0.5}
          stroke={uv ? UV_INK : '#4a5f66'}
          strokeWidth={Math.max(1, 0.35 * scale)}
          lineCap="round"
          opacity={0.7}
        />
      )}
    </Group>
  );
}

function ImageShape({
  layer,
  scale,
  uv,
}: LayerProps & { layer: Extract<DesignLayer, { type: 'image' }> }) {
  const path = assetPath(layer.assetKey);
  const img = useApiImage(path);
  const w = layer.widthMm * scale;
  const h = layer.heightMm * scale;
  if (!img)
    return (
      <Rect width={w} height={h} fill="#e3eaec" stroke="#b5c4c9" dash={[4, 3]} strokeWidth={1} />
    );
  let props: {
    x: number;
    y: number;
    width: number;
    height: number;
    crop?: { x: number; y: number; width: number; height: number };
  } = { x: 0, y: 0, width: w, height: h };
  if (layer.fit === 'contain') {
    const r = Math.min(w / img.width, h / img.height);
    props = {
      width: img.width * r,
      height: img.height * r,
      x: (w - img.width * r) / 2,
      y: (h - img.height * r) / 2,
    };
  } else if (layer.fit === 'cover') {
    const target = w / h;
    const source = img.width / img.height;
    props.crop =
      source > target
        ? {
            x: (img.width - img.height * target) / 2,
            y: 0,
            width: img.height * target,
            height: img.height,
          }
        : { x: 0, y: 0, width: img.width, height: img.width / target };
  }
  return <KImage image={img} {...props} opacity={uv ? 0.9 : 1} />;
}

function QrShape({
  layer,
  scale,
  data,
  uv,
}: LayerProps & { layer: Extract<DesignLayer, { type: 'qr' }> }) {
  const img = useQrImage(data.qrContent, {
    foreground: uv ? UV_INK : layer.foreground,
    background: uv ? UV_BG : layer.background,
    errorCorrection: layer.errorCorrection,
    margin: layer.quietZoneModules,
  });
  const size = Math.min(layer.widthMm, layer.heightMm) * scale;
  const w = layer.widthMm * scale;
  const h = layer.heightMm * scale;
  if (!img) return <Rect width={w} height={h} fill="#fff" />;
  return <KImage image={img} x={(w - size) / 2} y={(h - size) / 2} width={size} height={size} />;
}

function BarcodeShape({
  layer,
  scale,
  data,
  uv,
}: LayerProps & { layer: Extract<DesignLayer, { type: 'barcode' }> }) {
  const value = data.rawTokens ? layer.value : renderTemplateString(layer.value, data.values);
  const canvas = useBarcodeImage(value, {
    showText: layer.showText,
    color: uv ? UV_INK : layer.color,
  });
  const w = layer.widthMm * scale;
  const h = layer.heightMm * scale;
  if (!canvas)
    return (
      <Rect
        width={w}
        height={h}
        fill="#fff"
        opacity={0.4}
        stroke="#b5c4c9"
        dash={[3, 3]}
        strokeWidth={1}
      />
    );
  return <KImage image={canvas} width={w} height={h} />;
}

function TextShape({
  layer,
  scale,
  data,
  uv,
}: LayerProps & { layer: Extract<DesignLayer, { type: 'text' }> }) {
  const raw = data.rawTokens ? layer.text : renderTemplateString(layer.text, data.values);
  const text = layer.uppercase ? raw.toUpperCase() : raw;
  const w = layer.widthMm * scale;
  const h = layer.heightMm * scale;
  const maxPx = layer.fontSizePt * PT_TO_MM * scale;
  const letterPx = layer.letterSpacingPt * PT_TO_MM * scale;
  const fontSize = layer.autoShrink
    ? fitFontSize(text, w, h, maxPx, Math.max(3 * PT_TO_MM * scale, 1), {
        family: layer.fontFamily,
        weight: layer.fontWeight,
        italic: layer.italic,
        letterSpacingPx: letterPx,
      })
    : maxPx;
  const style =
    `${layer.italic ? 'italic ' : ''}${layer.fontWeight >= 600 ? 'bold' : layer.fontWeight >= 500 ? '500' : 'normal'}`.trim();
  return (
    <Text
      text={text}
      width={w}
      height={h}
      fontFamily={layer.fontFamily}
      fontSize={fontSize}
      fontStyle={style}
      fill={uv ? UV_INK : layer.color}
      align={layer.align}
      verticalAlign={layer.verticalAlign}
      letterSpacing={letterPx}
      lineHeight={1.15}
      wrap="word"
    />
  );
}

function ShapeShape({
  layer,
  scale,
  uv,
}: LayerProps & { layer: Extract<DesignLayer, { type: 'shape' }> }) {
  const w = layer.widthMm * scale;
  const h = layer.heightMm * scale;
  const fill = layer.fill ? (uv ? UV_INK : layer.fill) : undefined;
  const stroke = layer.stroke ? (uv ? UV_INK : layer.stroke) : undefined;
  const strokeWidth = layer.strokeWidthMm * scale;
  if (layer.shape === 'ellipse')
    return (
      <Ellipse
        x={w / 2}
        y={h / 2}
        radiusX={w / 2}
        radiusY={h / 2}
        fill={fill}
        stroke={stroke}
        strokeWidth={strokeWidth}
      />
    );
  if (layer.shape === 'line')
    return (
      <Line
        points={[0, h / 2, w, h / 2]}
        stroke={stroke ?? fill ?? '#000'}
        strokeWidth={Math.max(strokeWidth, 0.3 * scale)}
      />
    );
  return (
    <Rect
      width={w}
      height={h}
      fill={fill}
      stroke={stroke}
      strokeWidth={strokeWidth}
      cornerRadius={layer.shape === 'rounded-rect' ? layer.cornerRadiusMm * scale : 0}
    />
  );
}

function LayerBody(props: LayerProps) {
  const { layer } = props;
  switch (layer.type) {
    case 'text':
      return <TextShape {...props} layer={layer} />;
    case 'image':
      return <ImageShape {...props} layer={layer} />;
    case 'photo':
      return <PhotoShape {...props} layer={layer} />;
    case 'signature':
      return <SignatureShape {...props} layer={layer} />;
    case 'qr':
      return <QrShape {...props} layer={layer} />;
    case 'barcode':
      return <BarcodeShape {...props} layer={layer} />;
    case 'shape':
      return <ShapeShape {...props} layer={layer} />;
  }
}

// ───────────────────────── canvas ─────────────────────────

export const CardCanvas = forwardRef<CardCanvasHandle, CardCanvasProps>(
  function CardCanvas(props, ref) {
    const {
      doc,
      geometry,
      scale,
      data,
      mode,
      uv = false,
      selectedId = null,
      onSelect,
      onChange,
      showGrid = true,
      showSafe = true,
      showBleed = true,
      showRulers = true,
      snap = true,
    } = props;
    const editing = mode === 'edit';
    const stageRef = useRef<Konva.Stage>(null);
    const transformerRef = useRef<Konva.Transformer>(null);
    const guidesRef = useRef<Konva.Layer>(null);
    const overlayRef = useRef<Konva.Layer>(null);
    const nodes = useRef(new Map<string, Konva.Group>());

    const bleedMm = geometry.bleed.marginMm;
    const trimW = geometry.trim.widthMm;
    const trimH = geometry.trim.heightMm;
    const ruler = editing && showRulers ? RULER : 0;
    // origin of the TRIM rectangle inside the stage, in px
    const ox = ruler + (editing ? bleedMm * scale : 0);
    const oy = ox;
    const stageW = editing ? ruler + geometry.bleed.widthMm * scale : trimW * scale;
    const stageH = editing ? ruler + geometry.bleed.heightMm * scale : trimH * scale;
    const cardPxW = trimW * scale;
    const cardPxH = trimH * scale;
    const cornerPx = CR80.CORNER_RADIUS_MM * scale;

    useImperativeHandle(
      ref,
      () => ({
        exportPng: () => {
          const stage = stageRef.current;
          if (!stage) return null;
          const hidden = [guidesRef.current, overlayRef.current].filter(Boolean) as Konva.Layer[];
          const prev = hidden.map((l) => l.visible());
          hidden.forEach((l) => l.visible(false));
          const pixelRatio = geometry.trim.widthPx / cardPxW;
          const raw = stage.toCanvas({ x: ox, y: oy, width: cardPxW, height: cardPxH, pixelRatio });
          hidden.forEach((l, i) => l.visible(prev[i]!));
          // Konva rounds the canvas size; resample so the file is EXACTLY the CR80 pixel size at 300 DPI
          const out = document.createElement('canvas');
          out.width = geometry.trim.widthPx;
          out.height = geometry.trim.heightPx;
          const ctx = out.getContext('2d');
          if (!ctx) return null;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(raw as HTMLCanvasElement, 0, 0, out.width, out.height);
          return out.toDataURL('image/png');
        },
      }),
      [geometry.trim.widthPx, geometry.trim.heightPx, cardPxW, cardPxH, ox, oy],
    );

    // Attach the transformer to the selected node.
    const selected = doc.layers.find((l) => l.id === selectedId) ?? null;
    useEffect(() => {
      const tr = transformerRef.current;
      if (!tr) return;
      const node =
        editing && selected && selected.visible ? nodes.current.get(selected.id) : undefined;
      tr.nodes(node ? [node] : []);
      tr.getLayer()?.batchDraw();
    }, [editing, selected, doc, scale]);

    const handleTransformEnd = (layer: DesignLayer) => {
      const node = nodes.current.get(layer.id);
      if (!node || !onChange) return;
      const sx = node.scaleX();
      const sy = node.scaleY();
      const w = Math.max(1, layer.widthMm * sx);
      const h = Math.max(0.5, layer.heightMm * sy);
      // node coordinates are relative to the artwork group (already offset to the trim origin)
      const cx = node.x() / scale;
      const cy = node.y() / scale;
      let rotation = node.rotation() % 360;
      if (rotation > 180) rotation -= 360;
      if (rotation <= -180) rotation += 360;
      node.scaleX(1);
      node.scaleY(1);
      onChange(
        layer.id,
        {
          widthMm: round2(snapMm(w, snap, 0.5)),
          heightMm: round2(snapMm(h, snap, 0.5)),
          xMm: round2(cx - w / 2),
          yMm: round2(cy - h / 2),
          rotation: round2(rotation),
        },
        `xform-${layer.id}`,
      );
    };

    const background = uv ? UV_BG : doc.background.color;
    const bgImage = useApiImage(
      doc.background.imageKey ? assetPath(doc.background.imageKey) : null,
    );

    const cardClip = useMemo(
      () => (ctx: Konva.Context) => {
        const r = cornerPx;
        ctx.beginPath();
        ctx.moveTo(r, 0);
        ctx.arcTo(cardPxW, 0, cardPxW, cardPxH, r);
        ctx.arcTo(cardPxW, cardPxH, 0, cardPxH, r);
        ctx.arcTo(0, cardPxH, 0, 0, r);
        ctx.arcTo(0, 0, cardPxW, 0, r);
        ctx.closePath();
      },
      [cornerPx, cardPxW, cardPxH],
    );

    const bleedPx = bleedMm * scale;

    return (
      <Stage
        ref={stageRef}
        width={stageW}
        height={stageH}
        onMouseDown={(e) => {
          if (editing && e.target === e.target.getStage()) onSelect?.(null);
        }}
        onTouchStart={(e) => {
          if (editing && e.target === e.target.getStage()) onSelect?.(null);
        }}
        style={{ touchAction: 'none' }}
      >
        {/* artwork */}
        <Layer>
          <Group x={ox} y={oy} clipFunc={editing ? undefined : cardClip}>
            {/* background spans the bleed area so the printed bleed is visible while editing */}
            <Rect
              x={editing ? -bleedPx : 0}
              y={editing ? -bleedPx : 0}
              width={editing ? geometry.bleed.widthMm * scale : cardPxW}
              height={editing ? geometry.bleed.heightMm * scale : cardPxH}
              fill={background}
              onMouseDown={() => editing && onSelect?.(null)}
            />
            {bgImage && !uv && (
              <KImage
                image={bgImage}
                x={editing ? -bleedPx : 0}
                y={editing ? -bleedPx : 0}
                width={editing ? geometry.bleed.widthMm * scale : cardPxW}
                height={editing ? geometry.bleed.heightMm * scale : cardPxH}
                listening={false}
              />
            )}

            {doc.layers.map((layer) => {
              if (!layer.visible) return null;
              const w = layer.widthMm * scale;
              const h = layer.heightMm * scale;
              const draggable = editing && !layer.locked;
              return (
                <Group
                  key={layer.id}
                  id={layer.id}
                  ref={(node) => {
                    if (node) nodes.current.set(layer.id, node);
                    else nodes.current.delete(layer.id);
                  }}
                  x={(layer.xMm + layer.widthMm / 2) * scale}
                  y={(layer.yMm + layer.heightMm / 2) * scale}
                  offsetX={w / 2}
                  offsetY={h / 2}
                  rotation={layer.rotation}
                  opacity={layer.opacity}
                  draggable={draggable}
                  listening={editing}
                  onMouseDown={(e) => {
                    if (!editing) return;
                    e.cancelBubble = true;
                    onSelect?.(layer.id);
                  }}
                  onTap={() => editing && onSelect?.(layer.id)}
                  onDragMove={(e) => {
                    if (!snap) return;
                    const node = e.target;
                    // snap the TOP-LEFT of the (unrotated) box to the grid
                    const left = snapMm(node.x() / scale - layer.widthMm / 2, true);
                    const top = snapMm(node.y() / scale - layer.heightMm / 2, true);
                    node.x((left + layer.widthMm / 2) * scale);
                    node.y((top + layer.heightMm / 2) * scale);
                  }}
                  onDragEnd={(e) => {
                    const node = e.target;
                    onChange?.(
                      layer.id,
                      {
                        xMm: round2(node.x() / scale - layer.widthMm / 2),
                        yMm: round2(node.y() / scale - layer.heightMm / 2),
                      },
                      `drag-${layer.id}`,
                    );
                  }}
                  onTransformEnd={() => handleTransformEnd(layer)}
                >
                  {/* invisible hit box so the selection frame always matches the layer box */}
                  <Rect width={w} height={h} fill="rgba(0,0,0,0.001)" />
                  <LayerBody layer={layer} scale={scale} data={data} uv={uv} />
                </Group>
              );
            })}
          </Group>
        </Layer>

        {/* guides (hidden when exporting) */}
        <Layer ref={guidesRef} listening={false} visible={editing}>
          {editing && (
            <>
              {showGrid && (
                <Shape
                  sceneFunc={(ctx, shape) => {
                    const c = ctx._context;
                    c.save();
                    c.translate(ox, oy);
                    c.lineWidth = 1;
                    const maxX = trimW + bleedMm;
                    const maxY = trimH + bleedMm;
                    for (let mm = Math.ceil(-bleedMm); mm <= maxX; mm++) {
                      c.strokeStyle =
                        mm % 5 === 0 ? 'rgba(120,150,160,0.35)' : 'rgba(120,150,160,0.14)';
                      const x = Math.round(mm * scale) + 0.5;
                      c.beginPath();
                      c.moveTo(x, -bleedPx);
                      c.lineTo(x, maxY * scale);
                      c.stroke();
                    }
                    for (let mm = Math.ceil(-bleedMm); mm <= maxY; mm++) {
                      c.strokeStyle =
                        mm % 5 === 0 ? 'rgba(120,150,160,0.35)' : 'rgba(120,150,160,0.14)';
                      const y = Math.round(mm * scale) + 0.5;
                      c.beginPath();
                      c.moveTo(-bleedPx, y);
                      c.lineTo(maxX * scale, y);
                      c.stroke();
                    }
                    c.restore();
                    ctx.fillStrokeShape(shape);
                  }}
                />
              )}
              {/* trim edge */}
              <Rect
                x={ox}
                y={oy}
                width={cardPxW}
                height={cardPxH}
                stroke="#0b4f5c"
                strokeWidth={1.5}
                cornerRadius={cornerPx}
              />
              {showBleed && bleedMm > 0 && (
                <Rect
                  x={ox - bleedPx}
                  y={oy - bleedPx}
                  width={geometry.bleed.widthMm * scale}
                  height={geometry.bleed.heightMm * scale}
                  stroke="#e5484d"
                  strokeWidth={1}
                  dash={[5, 4]}
                />
              )}
              {showSafe && (
                <Rect
                  x={ox + geometry.safe.xMm * scale}
                  y={oy + geometry.safe.yMm * scale}
                  width={geometry.safe.widthMm * scale}
                  height={geometry.safe.heightMm * scale}
                  stroke="#12a150"
                  strokeWidth={1}
                  dash={[6, 4]}
                />
              )}
              {showRulers && (
                <Shape
                  sceneFunc={(ctx, shape) => {
                    const c = ctx._context;
                    c.save();
                    c.fillStyle = '#eef3f5';
                    c.fillRect(0, 0, stageW, RULER);
                    c.fillRect(0, 0, RULER, stageH);
                    c.strokeStyle = '#7b9199';
                    c.fillStyle = '#4b6870';
                    c.font = '10px Inter, sans-serif';
                    c.textBaseline = 'top';
                    c.lineWidth = 1;
                    const maxX = trimW + bleedMm;
                    const maxY = trimH + bleedMm;
                    c.textAlign = 'left';
                    for (let mm = 0; mm <= maxX; mm++) {
                      const x = ox + Math.round(mm * scale) + 0.5;
                      const major = mm % 10 === 0;
                      const mid = mm % 5 === 0;
                      c.beginPath();
                      c.moveTo(x, RULER);
                      c.lineTo(x, RULER - (major ? 12 : mid ? 8 : 4));
                      c.stroke();
                      if (major) c.fillText(String(mm), x + 2, 1);
                    }
                    for (let mm = 0; mm <= maxY; mm++) {
                      const y = oy + Math.round(mm * scale) + 0.5;
                      const major = mm % 10 === 0;
                      const mid = mm % 5 === 0;
                      c.beginPath();
                      c.moveTo(RULER, y);
                      c.lineTo(RULER - (major ? 12 : mid ? 8 : 4), y);
                      c.stroke();
                      if (major) {
                        c.save();
                        c.translate(1, y + 2);
                        c.rotate(-Math.PI / 2);
                        c.textAlign = 'right';
                        c.fillText(String(mm), 12, 0);
                        c.restore();
                      }
                    }
                    c.strokeStyle = '#c3d3d8';
                    c.strokeRect(0.5, 0.5, stageW - 1, RULER - 1);
                    c.strokeRect(0.5, 0.5, RULER - 1, stageH - 1);
                    c.restore();
                    ctx.fillStrokeShape(shape);
                  }}
                />
              )}
            </>
          )}
        </Layer>

        {/* selection handles */}
        <Layer ref={overlayRef} visible={editing}>
          <Transformer
            ref={transformerRef}
            rotateEnabled={!selected?.locked}
            resizeEnabled={!selected?.locked}
            keepRatio={selected?.type === 'qr' || selected?.type === 'photo'}
            rotationSnaps={[0, 45, 90, 135, 180, -135, -90, -45]}
            rotationSnapTolerance={4}
            anchorSize={9}
            anchorCornerRadius={2}
            borderStroke="#e6511a"
            anchorStroke="#e6511a"
            anchorFill="#ffffff"
            boundBoxFunc={(oldBox, newBox) =>
              newBox.width < 8 || newBox.height < 8 ? oldBox : newBox
            }
          />
        </Layer>
      </Stage>
    );
  },
);
