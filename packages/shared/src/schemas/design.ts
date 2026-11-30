import { z } from 'zod';
import { CARD_ORIENTATIONS } from '../constants/cr80';
import { PERSON_CATEGORY_VALUES } from '../constants/enums';
import { hexColorSchema, requiredText } from './common';

/**
 * Card design document stored in `CardTemplate.frontDesignJson / backDesignJson / uvOverlayJson`.
 * All geometry is in millimetres from the top-left of the trimmed CR80 card, so the Konva editor,
 * the server-side 300 DPI renderer and the print agent all agree on exact positions.
 */
const layerBase = z.object({
  id: z.string().min(1).max(64),
  name: z.string().max(80).optional(),
  xMm: z.number(),
  yMm: z.number(),
  widthMm: z.number().positive(),
  heightMm: z.number().positive(),
  rotation: z.number().min(-360).max(360).default(0),
  opacity: z.number().min(0).max(1).default(1),
  visible: z.boolean().default(true),
  locked: z.boolean().default(false),
});

export const textLayerSchema = layerBase.extend({
  type: z.literal('text'),
  /** May contain `{{fullName}}`-style dynamic tokens. */
  text: z.string().max(500),
  fontFamily: z.string().max(80).default('Inter'),
  fontSizePt: z.number().min(3).max(120).default(9),
  fontWeight: z
    .union([z.literal(400), z.literal(500), z.literal(600), z.literal(700)])
    .default(400),
  italic: z.boolean().default(false),
  color: hexColorSchema.default('#000000'),
  align: z.enum(['left', 'center', 'right']).default('left'),
  verticalAlign: z.enum(['top', 'middle', 'bottom']).default('top'),
  letterSpacingPt: z.number().default(0),
  uppercase: z.boolean().default(false),
  autoShrink: z.boolean().default(true),
});

export const imageLayerSchema = layerBase.extend({
  type: z.literal('image'),
  /** MinIO object key (logos, watermarks, backgrounds). */
  assetKey: z.string().min(1).max(512),
  fit: z.enum(['contain', 'cover', 'stretch']).default('contain'),
});

export const photoLayerSchema = layerBase.extend({
  type: z.literal('photo'),
  shape: z.enum(['circle', 'rounded-rect', 'rect']).default('rounded-rect'),
  cornerRadiusMm: z.number().min(0).default(2),
  borderColor: hexColorSchema.optional(),
  borderWidthMm: z.number().min(0).default(0),
});

export const signatureLayerSchema = layerBase.extend({
  type: z.literal('signature'),
  borderColor: hexColorSchema.optional(),
});

export const qrLayerSchema = layerBase.extend({
  type: z.literal('qr'),
  errorCorrection: z.enum(['L', 'M', 'Q', 'H']).default('M'),
  foreground: hexColorSchema.default('#000000'),
  background: hexColorSchema.default('#FFFFFF'),
  quietZoneModules: z.number().int().min(0).max(8).default(2),
});

export const barcodeLayerSchema = layerBase.extend({
  type: z.literal('barcode'),
  format: z.literal('CODE128').default('CODE128'),
  /** Template string, normally `{{cardSerialNo}}`. */
  value: z.string().min(1).max(120).default('{{cardSerialNo}}'),
  showText: z.boolean().default(true),
  color: hexColorSchema.default('#000000'),
});

export const shapeLayerSchema = layerBase.extend({
  type: z.literal('shape'),
  shape: z.enum(['rect', 'rounded-rect', 'ellipse', 'line']).default('rect'),
  fill: hexColorSchema.nullable().default(null),
  stroke: hexColorSchema.nullable().default(null),
  strokeWidthMm: z.number().min(0).default(0),
  cornerRadiusMm: z.number().min(0).default(0),
});

export const designLayerSchema = z.discriminatedUnion('type', [
  textLayerSchema,
  imageLayerSchema,
  photoLayerSchema,
  signatureLayerSchema,
  qrLayerSchema,
  barcodeLayerSchema,
  shapeLayerSchema,
]);
export type DesignLayer = z.infer<typeof designLayerSchema>;
export type DesignLayerType = DesignLayer['type'];

export const designDocumentSchema = z
  .object({
    version: z.literal(1).default(1),
    background: z
      .object({
        color: hexColorSchema.default('#FFFFFF'),
        imageKey: z.string().max(512).nullable().default(null),
      })
      .default({ color: '#FFFFFF', imageKey: null }),
    /** Painted bottom-to-top in array order. */
    layers: z.array(designLayerSchema).max(200).default([]),
  })
  .superRefine((doc, ctx) => {
    const seen = new Set<string>();
    doc.layers.forEach((layer, index) => {
      if (seen.has(layer.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['layers', index, 'id'],
          message: 'validation.duplicateLayerId',
        });
      }
      seen.add(layer.id);
    });
  });
export type DesignDocument = z.infer<typeof designDocumentSchema>;

export const cardTemplateSchema = z.object({
  name: requiredText(120),
  category: z.enum(PERSON_CATEGORY_VALUES).nullable().optional(),
  orientation: z.enum(CARD_ORIENTATIONS).default('LANDSCAPE'),
  frontDesign: designDocumentSchema,
  backDesign: designDocumentSchema,
  uvOverlay: designDocumentSchema.nullable().optional(),
  isDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
});
export type CardTemplateInput = z.infer<typeof cardTemplateSchema>;

export function createEmptyDesign(): DesignDocument {
  return designDocumentSchema.parse({});
}

/** Update body: every field optional and — unlike the create schema — no defaults, so a PATCH never resets anything. */
export const cardTemplateUpdateSchema = z.object({
  name: requiredText(120).optional(),
  category: z.enum(PERSON_CATEGORY_VALUES).nullable().optional(),
  orientation: z.enum(CARD_ORIENTATIONS).optional(),
  frontDesign: designDocumentSchema.optional(),
  backDesign: designDocumentSchema.optional(),
  uvOverlay: designDocumentSchema.nullable().optional(),
  isDefault: z.boolean().optional(),
  isActive: z.boolean().optional(),
});
export type CardTemplateUpdateInput = z.infer<typeof cardTemplateUpdateSchema>;
