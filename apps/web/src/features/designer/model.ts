import {
  CR80,
  createEmptyDesign,
  designLayerSchema,
  getCardGeometry,
  type CardGeometry,
  type CardOrientation,
  type DesignDocument,
  type DesignLayer,
  type DesignLayerType,
  type DynamicField,
  type DynamicFieldValues,
  type PersonCategory,
} from '@670pass/shared';

export type {
  CardGeometry,
  DesignDocument,
  DesignLayer,
  DesignLayerType,
  DynamicField,
  DynamicFieldValues,
};

export type DesignSide = 'front' | 'back' | 'uv';

export interface EditorState {
  name: string;
  category: PersonCategory | null;
  orientation: CardOrientation;
  isDefault: boolean;
  isActive: boolean;
  front: DesignDocument;
  back: DesignDocument;
  /** Optional UV security overlay (null = none) */
  uv: DesignDocument | null;
}

/** Millimetres → CSS pixels at a given zoom (px per mm). 1 mm = 3.7795 css px at 100%. */
export const BASE_PX_PER_MM = 96 / 25.4;

export const GRID_MM = 1;

export function geometryFor(
  orientation: CardOrientation,
  bleedMm: number = CR80.DEFAULT_BLEED_MM,
): CardGeometry {
  return getCardGeometry({ orientation, bleedMm });
}

export function emptyEditorState(): EditorState {
  return {
    name: '',
    category: null,
    orientation: 'LANDSCAPE',
    isDefault: false,
    isActive: true,
    front: createEmptyDesign(),
    back: createEmptyDesign(),
    uv: null,
  };
}

export function snapMm(value: number, enabled: boolean, grid = GRID_MM): number {
  const v = enabled ? Math.round(value / grid) * grid : value;
  return Math.round(v * 100) / 100;
}

export function newLayerId(prefix: string = 'layer'): string {
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${rand}`;
}

interface NewLayerOptions {
  text?: string;
  assetKey?: string;
  name?: string;
}

/** Builds a fully-defaulted layer by running it through the shared schema. */
export function createLayer(
  type: DesignLayerType,
  geometry: CardGeometry,
  options: NewLayerOptions = {},
): DesignLayer {
  const { safe, trim } = geometry;
  const id = newLayerId(type);
  const x = safe.xMm;
  const y = safe.yMm;
  const base = { id, xMm: x, yMm: y };
  switch (type) {
    case 'text':
      return designLayerSchema.parse({
        ...base,
        type,
        name: options.name,
        widthMm: Math.min(45, safe.widthMm),
        heightMm: 6,
        text: options.text ?? 'Text',
      });
    case 'image':
      return designLayerSchema.parse({
        ...base,
        type,
        name: options.name,
        widthMm: 20,
        heightMm: 20,
        assetKey: options.assetKey ?? 'branding/logo.png',
      });
    case 'photo':
      return designLayerSchema.parse({
        ...base,
        type,
        name: options.name,
        widthMm: 24,
        heightMm: 32,
      });
    case 'signature':
      return designLayerSchema.parse({
        ...base,
        type,
        name: options.name,
        widthMm: 30,
        heightMm: 10,
      });
    case 'qr':
      return designLayerSchema.parse({
        ...base,
        type,
        name: options.name,
        widthMm: 18,
        heightMm: 18,
      });
    case 'barcode':
      return designLayerSchema.parse({
        ...base,
        type,
        name: options.name,
        widthMm: Math.min(45, safe.widthMm),
        heightMm: 10,
      });
    case 'shape':
      return designLayerSchema.parse({
        ...base,
        type,
        name: options.name,
        widthMm: Math.min(30, trim.widthMm - 2 * x),
        heightMm: 10,
        fill: '#0B4F5C',
      });
  }
}

export function updateLayer(
  doc: DesignDocument,
  id: string,
  patch: Partial<DesignLayer>,
): DesignDocument {
  return {
    ...doc,
    layers: doc.layers.map((l) => (l.id === id ? ({ ...l, ...patch } as DesignLayer) : l)),
  };
}

export function removeLayer(doc: DesignDocument, id: string): DesignDocument {
  return { ...doc, layers: doc.layers.filter((l) => l.id !== id) };
}

export function duplicateLayer(
  doc: DesignDocument,
  id: string,
): { doc: DesignDocument; newId: string | null } {
  const index = doc.layers.findIndex((l) => l.id === id);
  const source = doc.layers[index];
  if (!source) return { doc, newId: null };
  const copy = {
    ...source,
    id: newLayerId(source.type),
    xMm: source.xMm + 2,
    yMm: source.yMm + 2,
    locked: false,
  } as DesignLayer;
  const layers = [...doc.layers];
  layers.splice(index + 1, 0, copy);
  return { doc: { ...doc, layers }, newId: copy.id };
}

/** Moves a layer one step towards the front (+1) or back (-1) of the paint order. */
export function moveLayerOrder(doc: DesignDocument, id: string, direction: 1 | -1): DesignDocument {
  const index = doc.layers.findIndex((l) => l.id === id);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= doc.layers.length) return doc;
  const layers = [...doc.layers];
  const [item] = layers.splice(index, 1);
  layers.splice(target, 0, item!);
  return { ...doc, layers };
}

export function reorderLayer(
  doc: DesignDocument,
  fromIndex: number,
  toIndex: number,
): DesignDocument {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= doc.layers.length ||
    toIndex >= doc.layers.length
  )
    return doc;
  const layers = [...doc.layers];
  const [item] = layers.splice(fromIndex, 1);
  layers.splice(toIndex, 0, item!);
  return { ...doc, layers };
}

/** True when any part of the (unrotated) layer lies outside the safe rectangle. */
export function isOutsideSafeZone(
  layer: Pick<DesignLayer, 'xMm' | 'yMm' | 'widthMm' | 'heightMm'>,
  geometry: CardGeometry,
): boolean {
  const { safe } = geometry;
  const eps = 0.01;
  return (
    layer.xMm < safe.xMm - eps ||
    layer.yMm < safe.yMm - eps ||
    layer.xMm + layer.widthMm > safe.xMm + safe.widthMm + eps ||
    layer.yMm + layer.heightMm > safe.yMm + safe.heightMm + eps
  );
}

/**
 * When the orientation flips, rotate every layer position into the new frame so the design stays on
 * the card (portrait cards are landscape cards turned 90° anticlockwise: x' = y, y' = W - x - w).
 * Layer sizes are kept; callers should review the layout.
 */
export function reflowForOrientation(
  doc: DesignDocument,
  from: CardOrientation,
  to: CardOrientation,
): DesignDocument {
  if (from === to) return doc;
  const fromGeo = getCardGeometry({ orientation: from });
  const toGeo = getCardGeometry({ orientation: to });
  const clampTo = (v: number, size: number, max: number) =>
    Math.min(Math.max(v, 0), Math.max(0, max - size));
  return {
    ...doc,
    layers: doc.layers.map((l) => {
      const nx = from === 'LANDSCAPE' ? l.yMm : fromGeo.trim.heightMm - l.yMm - l.heightMm;
      const ny = from === 'LANDSCAPE' ? fromGeo.trim.widthMm - l.xMm - l.widthMm : l.xMm;
      return {
        ...l,
        xMm: Math.round(clampTo(nx, l.widthMm, toGeo.trim.widthMm) * 100) / 100,
        yMm: Math.round(clampTo(ny, l.heightMm, toGeo.trim.heightMm) * 100) / 100,
      } as DesignLayer;
    }),
  };
}

export const SAMPLE_VALUES: Record<'en' | 'tet' | 'pt' | 'id', DynamicFieldValues> = {
  en: {
    fullName: 'Maria da Silva',
    employeeOrMemberNo: 'E-0001',
    titleOrRank: 'Senior Officer',
    department: 'Human Resources',
    issueDate: '30 Nov 2026',
    expiryDate: '30 Nov 2029',
    cardSerialNo: 'PASS-2026-000001',
    category: 'Permanent staff',
    bloodType: 'O+',
    orgName: 'Organisation',
  },
  tet: {
    fullName: 'Maria da Silva',
    employeeOrMemberNo: 'E-0001',
    titleOrRank: 'Ofisiál Superiór',
    department: 'Rekursu Umanu',
    issueDate: '30 Nov 2026',
    expiryDate: '30 Nov 2029',
    cardSerialNo: 'PASS-2026-000001',
    category: 'Funsionáriu permanente',
    bloodType: 'O+',
    orgName: 'Organizasaun',
  },
  pt: {
    fullName: 'Maria da Silva',
    employeeOrMemberNo: 'E-0001',
    titleOrRank: 'Oficial Superior',
    department: 'Recursos Humanos',
    issueDate: '30 de novembro de 2026',
    expiryDate: '30 de novembro de 2029',
    cardSerialNo: 'PASS-2026-000001',
    category: 'Funcionário permanente',
    bloodType: 'O+',
    orgName: 'Organização',
  },
  id: {
    fullName: 'Maria da Silva',
    employeeOrMemberNo: 'E-0001',
    titleOrRank: 'Petugas Senior',
    department: 'Sumber Daya Manusia',
    issueDate: '30 Nov 2026',
    expiryDate: '30 Nov 2029',
    cardSerialNo: 'PASS-2026-000001',
    category: 'Pegawai tetap',
    bloodType: 'O+',
    orgName: 'Organisasi',
  },
};

export const FONT_FAMILIES = [
  'Inter',
  'Arial',
  'Helvetica',
  'Georgia',
  'Times New Roman',
  'Verdana',
  'Courier New',
] as const;

/** pt → mm (1 pt = 1/72 in) */
export const PT_TO_MM = 25.4 / 72;
