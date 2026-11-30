import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createEmptyDesign, designDocumentSchema, type DesignLayerType } from '@670pass/shared';
import {
  createLayer,
  duplicateLayer,
  geometryFor,
  isOutsideSafeZone,
  moveLayerOrder,
  reflowForOrientation,
  removeLayer,
  reorderLayer,
  snapMm,
  updateLayer,
} from '@/features/designer/model';
import { useHistory } from '@/features/designer/use-history';

const landscape = geometryFor('LANDSCAPE');
const TYPES: DesignLayerType[] = ['text', 'image', 'photo', 'signature', 'qr', 'barcode', 'shape'];

describe('designer model', () => {
  it('builds a schema-valid layer of every type, inside the safe zone', () => {
    for (const type of TYPES) {
      const layer = createLayer(type, landscape);
      expect(layer.type).toBe(type);
      expect(layer.id).toMatch(new RegExp(`^${type}-`));
      expect(isOutsideSafeZone(layer, landscape)).toBe(false);
    }
    const doc = { ...createEmptyDesign(), layers: TYPES.map((t) => createLayer(t, landscape)) };
    expect(designDocumentSchema.safeParse(doc).success).toBe(true);
  });

  it('snaps to the grid only when enabled and rounds to 0.01 mm', () => {
    expect(snapMm(12.4, true)).toBe(12);
    expect(snapMm(12.6, true)).toBe(13);
    expect(snapMm(12.4567, false)).toBe(12.46);
    expect(snapMm(7.26, true, 0.5)).toBe(7.5);
  });

  it('flags layers that leave the safe zone', () => {
    const base = createLayer('shape', landscape);
    expect(isOutsideSafeZone({ ...base, xMm: 0 }, landscape)).toBe(true);
    expect(
      isOutsideSafeZone({ ...base, xMm: 3, yMm: 3, widthMm: 79.6, heightMm: 47.98 }, landscape),
    ).toBe(false);
    expect(
      isOutsideSafeZone({ ...base, xMm: 3, yMm: 3, widthMm: 80, heightMm: 48 }, landscape),
    ).toBe(true);
  });

  it('updates, removes, duplicates and re-orders layers immutably', () => {
    const a = createLayer('text', landscape, { text: 'A' });
    const b = createLayer('qr', landscape);
    const c = createLayer('shape', landscape);
    const doc = { ...createEmptyDesign(), layers: [a, b, c] };

    expect(updateLayer(doc, b.id, { xMm: 20 }).layers[1]!.xMm).toBe(20);
    expect(doc.layers[1]!.xMm).toBe(b.xMm); // original untouched
    expect(removeLayer(doc, a.id).layers.map((l) => l.id)).toEqual([b.id, c.id]);

    const dup = duplicateLayer(doc, a.id);
    expect(dup.doc.layers).toHaveLength(4);
    expect(dup.doc.layers[1]!.id).toBe(dup.newId);
    expect(dup.doc.layers[1]!.id).not.toBe(a.id);
    expect(dup.doc.layers[1]!.xMm).toBe(a.xMm + 2);

    expect(moveLayerOrder(doc, a.id, 1).layers.map((l) => l.id)).toEqual([b.id, a.id, c.id]);
    expect(moveLayerOrder(doc, a.id, -1)).toBe(doc); // already at the back
    expect(moveLayerOrder(doc, c.id, 1)).toBe(doc); // already at the front
    expect(reorderLayer(doc, 0, 2).layers.map((l) => l.id)).toEqual([b.id, c.id, a.id]);
  });

  it('keeps layers on the card when the orientation flips', () => {
    const doc = {
      ...createEmptyDesign(),
      layers: [
        { ...createLayer('photo', landscape), xMm: 5, yMm: 10 },
        { ...createLayer('shape', landscape), xMm: 50, yMm: 40, widthMm: 30, heightMm: 10 },
      ],
    };
    const portrait = geometryFor('PORTRAIT');
    const turned = reflowForOrientation(doc, 'LANDSCAPE', 'PORTRAIT');
    for (const l of turned.layers) {
      expect(l.xMm).toBeGreaterThanOrEqual(0);
      expect(l.yMm).toBeGreaterThanOrEqual(0);
      expect(l.xMm + l.widthMm).toBeLessThanOrEqual(portrait.trim.widthMm + 0.01);
      expect(l.yMm + l.heightMm).toBeLessThanOrEqual(portrait.trim.heightMm + 0.01);
    }
    expect(reflowForOrientation(doc, 'LANDSCAPE', 'LANDSCAPE')).toBe(doc);
  });
});

describe('useHistory', () => {
  it('supports undo and redo and clears redo on a new edit', () => {
    const { result } = renderHook(() => useHistory(0));
    act(() => result.current.update((n) => n + 1));
    act(() => result.current.update((n) => n + 1));
    expect(result.current.state).toBe(2);
    act(() => result.current.undo());
    expect(result.current.state).toBe(1);
    expect(result.current.canRedo).toBe(true);
    act(() => result.current.redo());
    expect(result.current.state).toBe(2);
    act(() => result.current.undo());
    act(() => result.current.update((n) => n + 10));
    expect(result.current.state).toBe(11);
    expect(result.current.canRedo).toBe(false);
  });

  it('collapses rapid updates sharing a coalesce key into one step', () => {
    const { result } = renderHook(() => useHistory(0));
    act(() => {
      result.current.update((n) => n + 1, { coalesce: 'drag' });
      result.current.update((n) => n + 1, { coalesce: 'drag' });
      result.current.update((n) => n + 1, { coalesce: 'drag' });
    });
    expect(result.current.state).toBe(3);
    act(() => result.current.undo());
    expect(result.current.state).toBe(0);
    expect(result.current.canUndo).toBe(false);
  });

  it('ignores no-op updates and resets history', () => {
    const { result } = renderHook(() => useHistory({ a: 1 }));
    act(() => result.current.update((s) => s));
    expect(result.current.canUndo).toBe(false);
    act(() => result.current.update((s) => ({ ...s, a: 2 })));
    act(() => result.current.reset({ a: 99 }));
    expect(result.current.state.a).toBe(99);
    expect(result.current.canUndo).toBe(false);
  });
});
