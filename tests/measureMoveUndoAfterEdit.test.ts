/**
 * measureMoveUndoAfterEdit.test.ts
 *
 * Undo after a vertex move puts back the record as it was before the drag. A
 * rename, a resample or a re-cut made after the drag is a later edit, so it
 * drops that step: Undo must not bring back the old name, the old chart or the
 * chart cut along the old up axis.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import type { Vec3 } from '../src/render/navMath';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ ns: true });
  (globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, removeEventListener: () => {} };
});

interface Internals {
  _lastCanvas: unknown;
  _handlePointerDown(e: unknown): void;
  _handleDragMove(e: unknown): void;
  _endDrag(e?: unknown): void;
}

const len = (a: Vec3, b: Vec3) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);

async function movedProfile() {
  const { MeasureController, NOTHING_TO_UNDO_HINT } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setPicker((x, y) => ({ point: [x, y, 0] as Vec3, layer: undefined }));
  const inner = measure as unknown as Internals;
  const rect = () => ({ left: 0, top: 0, width: 200, height: 100 });
  inner._lastCanvas = { clientWidth: 200, clientHeight: 100, getBoundingClientRect: rect };
  (measure as unknown as { _draw: { element: { getBoundingClientRect: unknown } } })._draw.element.getBoundingClientRect = rect;
  measure.setActive(true);
  measure.setProfileSampler((a, b, o) => {
    const n = o?.sampleCount ?? 2;
    return Array.from({ length: n }, (_, i) => ({ distance: (len(a, b) * i) / (n - 1), height: 1 }));
  });
  measure.setKind('profile');
  measure.addPoint([0, 0, 0]);
  measure.addPoint([0.5, 0, 0]);
  const m = measure.getMeasurements()[0]!;
  inner._handlePointerDown({ target: { dataset: { mid: m.id, vi: '1' } }, clientX: 50, clientY: 50, preventDefault: () => {} });
  inner._handleDragMove({ clientX: 70, clientY: 50, pointerType: 'mouse' });
  inner._endDrag({ clientX: 70, clientY: 50 });
  expect(m.points[1][0]).toBeCloseTo(-0.3, 9);
  expect(m.profileChart?.[1]!.distance).toBeCloseTo(0.3, 9);
  const hint = () => (measure.hint as unknown as { querySelectorAll(s: string): { textContent: string }[] }).querySelectorAll('.olv-measure-hint-text')[0]!.textContent;
  return { measure, m, hint, NOTHING_TO_UNDO_HINT };
}

describe('undo of a vertex move after a later edit', () => {
  it('keeps a rename made after the drag', async () => {
    const { measure, m, hint, NOTHING_TO_UNDO_HINT } = await movedProfile();
    measure.renameMeasurement(m.id, 'Ridge line');
    measure.undoLastPoint();
    expect(m.name).toBe('Ridge line');
    expect(hint()).toBe(NOTHING_TO_UNDO_HINT);
  });

  it('keeps a resample made after the drag', async () => {
    const { measure, m, hint, NOTHING_TO_UNDO_HINT } = await movedProfile();
    expect(measure.resampleProfile(m.id, { corridorWidthM: null, groundPercentile: null, sampleCount: 9 })).toBe(true);
    const chart = m.profileChart;
    expect(chart).toHaveLength(9);
    measure.undoLastPoint();
    expect(m.profileChart).toBe(chart);
    expect(m.points[1][0]).toBeCloseTo(-0.3, 9);
    expect(hint()).toBe(NOTHING_TO_UNDO_HINT);
  });

  it('keeps a re-cut made after the drag', async () => {
    const { measure, m, hint, NOTHING_TO_UNDO_HINT } = await movedProfile();
    measure.recutDerived();
    measure.undoLastPoint();
    expect(m.points[1][0]).toBeCloseTo(-0.3, 9);
    expect(hint()).toBe(NOTHING_TO_UNDO_HINT);
  });

  it('keeps an in-place resample made after the drag', async () => {
    const { measure, m, hint, NOTHING_TO_UNDO_HINT } = await movedProfile();
    measure.resampleProfilesInPlace();
    measure.undoLastPoint();
    expect(m.points[1][0]).toBeCloseTo(-0.3, 9);
    expect(hint()).toBe(NOTHING_TO_UNDO_HINT);
  });
});
