/**
 * measureDragRederive.test.ts
 *
 * Dragging a vertex of a placed profile or volume re-cuts its chart or its cut
 * and fill along the edited outline. When that cannot be done, the old record
 * is cleared and the reason is given, never kept beside the new outline.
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

async function makeController() {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  // The pick is the NDC position itself, so a drag lands somewhere known.
  measure.setPicker((x, y) => ({ point: [x, y, 0] as Vec3, layer: undefined }));
  const inner = measure as unknown as Internals;
  const rect = () => ({ left: 0, top: 0, width: 200, height: 100 });
  inner._lastCanvas = { clientWidth: 200, clientHeight: 100, getBoundingClientRect: rect };
  (measure as unknown as { _draw: { element: { getBoundingClientRect: unknown } } })._draw.element.getBoundingClientRect = rect;
  measure.setActive(true);
  return { measure, inner };
}

/** Drag vertex `vi` from (50, 50) to (50 + dx, 50) CSS px and release. */
function drag(inner: Internals, mid: string, vi: number, dx: number): void {
  inner._handlePointerDown({ target: { dataset: { mid, vi: String(vi) } }, clientX: 50, clientY: 50, preventDefault: () => {} });
  inner._handleDragMove({ clientX: 50 + dx, clientY: 50, pointerType: 'mouse' });
  inner._endDrag({ clientX: 50 + dx, clientY: 50 });
}

const len = (a: Vec3, b: Vec3) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);

describe('dragging a profile endpoint', () => {
  it('re-samples the chart along the edited line', async () => {
    const { measure, inner } = await makeController();
    measure.setProfileSampler((a, b) => [{ distance: 0, height: 0 }, { distance: len(a, b), height: 1 }]);
    measure.setKind('profile');
    measure.addPoint([0, 0, 0]);
    measure.addPoint([0.5, 0, 0]);
    const m = measure.getMeasurements()[0];
    expect(m.profileChart?.[1].distance).toBeCloseTo(0.5, 9);
    drag(inner, m.id, 1, 20);
    expect(m.points[1][0]).toBeCloseTo(-0.3, 9);
    expect(m.profileChart?.[1].distance).toBeCloseTo(0.3, 9);
    expect(m.derivedWithheld).toBeUndefined();
  });

  it('clears the chart and says why when the line cannot be re-sampled', async () => {
    const { measure, inner } = await makeController();
    let fail = false;
    measure.setProfileSampler((a, b) => {
      if (fail) throw new Error('no points');
      return [{ distance: 0, height: 0 }, { distance: len(a, b), height: 1 }];
    });
    measure.setKind('profile');
    measure.addPoint([0, 0, 0]);
    measure.addPoint([0.5, 0, 0]);
    const m = measure.getMeasurements()[0];
    fail = true;
    drag(inner, m.id, 1, 20);
    expect(m.profileChart).toBeUndefined();
    const row = measure.getSummaries().find((s) => s.id === m.id) as { profileChartWithheld?: string };
    expect(row.profileChartWithheld).toMatch(/endpoint moved/);
  });
});

describe('dragging a volume vertex', () => {
  const record = (fill: number) => ({ fill, cut: 0, net: fill, referenceZ: 0, footprintArea: 1, pointsInPolygon: 1000, densityNative: 1, confidence: 'high' });

  it('re-computes cut and fill for the edited outline', async () => {
    const { measure, inner } = await makeController();
    // The fill follows the first vertex, so a stale record is visible.
    measure.setVolumeSampler((poly) => record(10 + poly[0][0]) as never);
    measure.setKind('volume');
    for (const p of [[0.5, 0, 0], [0.9, 0, 0], [0.9, 0.5, 0]] as Vec3[]) measure.addPoint(p);
    measure.finishCurrent();
    const m = measure.getMeasurements()[0];
    expect(m.volume?.fill).toBeCloseTo(10.5, 9);
    drag(inner, m.id, 0, 20);
    expect(m.volume?.fill).toBeCloseTo(9.7, 9);
  });

  it('clears cut and fill and says why when they cannot be re-computed', async () => {
    const { measure, inner } = await makeController();
    let fail = false;
    measure.setVolumeSampler(() => (fail ? null : (record(5) as never)));
    measure.setKind('volume');
    for (const p of [[0.5, 0, 0], [0.9, 0, 0], [0.9, 0.5, 0]] as Vec3[]) measure.addPoint(p);
    measure.finishCurrent();
    const m = measure.getMeasurements()[0];
    fail = true;
    drag(inner, m.id, 0, 20);
    expect(m.volume).toBeUndefined();
    expect(m.derivedWithheld).toMatch(/edited/);
  });
});
