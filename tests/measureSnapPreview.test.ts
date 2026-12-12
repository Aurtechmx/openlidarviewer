/**
 * measureSnapPreview.test.ts
 *
 * With snapping on, the hover preview shows where a click will land before it
 * is placed: the cursor moves to the snap target, a ring marks it and a tag
 * names it in the words the hint uses after placement. The click then places
 * the point the preview showed, with no second lookup. Nothing in range shows
 * the plain cursor.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import type { Vec3 } from '../src/render/measure/types';
import type { MeasureController as MC } from '../src/render/measure/MeasureController';
import type { OverlayModel } from '../src/render/measure/MeasureOverlay';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ ns: true });
  (globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, removeEventListener: () => {} };
});

interface Inner {
  _resolveSnap(p: Vec3): unknown;
  _buildModel(): OverlayModel;
  _draft: { points: Vec3[] } | null;
}

async function controller(snap: (p: Vec3) => unknown) {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const m = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  m.setContext({ worldUp: [0, 0, 1], origin: null });
  m.setCrsKnown(true);
  m.setUnitToMetres(1);
  m.setActive(true);
  m.setKind('polyline');
  m.setSnapMode('geometry');
  const inner = m as unknown as Inner;
  const spy = vi.fn(snap);
  inner._resolveSnap = spy;
  return { m: m as MC, inner, spy };
}

describe('the snap preview', () => {
  it('moves the cursor onto the target, rings it with its name, and the click places that point', async () => {
    const { m, inner, spy } = await controller(() => ({ kind: 'endpoint', position: [1, 1, 1], distance: 0.2 }));
    m.addPoint([5, 5, 5]); // a first point, so the rubber band runs to the cursor
    spy.mockClear();
    m.setCursor([0.9, 1, 1]);
    const model = inner._buildModel();
    const ring = model.vertices.filter((v) => (v.role as string) === 'snap-preview');
    expect(ring).toHaveLength(1);
    expect(ring[0]!.p).toEqual([1, 1, 1]);
    expect(model.labels.some((l) => l.text === 'measurement vertex')).toBe(true);
    expect(model.edges.some((e) => e.style === 'preview' && e.b[0] === 1 && e.b[1] === 1)).toBe(true);
    m.addPoint([0.9, 1, 1]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(inner._draft?.points.at(-1)).toEqual([1, 1, 1]);
  });

  it('names a snap to a real return as the hint does', async () => {
    const { m, inner } = await controller(() => ({ kind: 'point', position: [2, 0, 0], distance: 0.1 }));
    m.setCursor([2.1, 0, 0]);
    expect(inner._buildModel().labels.some((l) => l.text === 'nearest point (measured return)')).toBe(true);
  });

  it('shows the plain cursor with nothing in range', async () => {
    const { m, inner } = await controller(() => null);
    m.addPoint([5, 5, 5]);
    m.setCursor([0, 0, 0]);
    const model = inner._buildModel();
    expect(model.vertices.some((v) => (v.role as string) === 'snap-preview')).toBe(false);
    expect(model.edges.some((e) => e.style === 'preview' && e.b[0] === 0)).toBe(true);
  });
});
