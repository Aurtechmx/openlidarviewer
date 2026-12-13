/**
 * measurePolylineClose.test.ts
 *
 * The first vertex of a Polyline draft carries the same close ring as an Area.
 * Clicking it closes the path: the closing side is stored, drawn and counted,
 * instead of the path ending one side short.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import type { Vec3 } from '../src/render/navMath';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ ns: true });
  (globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, removeEventListener: () => {} };
});

async function make() {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  const inner = measure as unknown as {
    _lastCanvas: unknown;
    _lastCamera: unknown;
    _draw: { project(p: Vec3): { x: number; y: number } };
    _hintEl: { textContent: string };
    _handlePointerDown(e: unknown): void;
    _handleDragMove(e: unknown): void;
    _endDrag(e?: unknown): void;
  };
  // Screen position = world X/Y, so a click at a vertex's X/Y lands on it.
  const rect = () => ({ left: 0, top: 0, width: 200, height: 100 });
  inner._lastCanvas = { clientWidth: 200, clientHeight: 100, getBoundingClientRect: rect };
  (measure as unknown as { _draw: { element: { getBoundingClientRect: unknown } } })._draw.element.getBoundingClientRect = rect;
  inner._lastCamera = {};
  inner._draw.project = (p) => ({ x: p[0], y: p[1] });
  measure.setPicker((x, y) => ({ point: [x, y, 0] as Vec3, layer: undefined }));
  measure.setActive(true);
  measure.setKind('polyline');
  return { measure, inner };
}

describe('clicking the first vertex of a polyline', () => {
  it('closes the path and counts the closing side', async () => {
    const { measure, inner } = await make();
    for (const p of [[10, 10, 0], [20, 10, 0], [20, 20, 0], [10, 20, 0]] as Vec3[]) measure.addPoint(p);
    expect(inner._hintEl.textContent).toMatch(/close the loop/);
    measure.clickAt(11, 11);
    const [m] = measure.getMeasurements();
    expect(m.points).toHaveLength(5);
    expect(m.points[4]).toEqual([10, 10, 0]);
    expect(measure.getSummaries()[0].value).toMatch(/^40/);
  });

  it('just finishes a two-point path', async () => {
    const { measure } = await make();
    for (const p of [[10, 10, 0], [20, 10, 0]] as Vec3[]) measure.addPoint(p);
    expect((measure as unknown as { _hintEl: { textContent: string } })._hintEl.textContent).not.toMatch(/close the loop/);
    measure.clickAt(10, 10);
    expect(measure.getMeasurements()[0].points).toHaveLength(2);
  });
});

describe('dragging the start of a closed polyline', () => {
  for (const vi of [0, 4]) {
    it(`keeps the loop closed when handle ${vi} is dragged`, async () => {
      const { measure, inner } = await make();
      for (const p of [[10, 10, 0], [20, 10, 0], [20, 20, 0], [10, 20, 0]] as Vec3[]) measure.addPoint(p);
      measure.clickAt(11, 11);
      const [m] = measure.getMeasurements();
      // The pick maps NDC back to CSS px, so the release point is where the start lands.
      measure.setPicker((x, y) => ({ point: [((x + 1) / 2) * 200, ((1 - y) / 2) * 100, 0] as Vec3, layer: undefined }));
      inner._handlePointerDown({ target: { dataset: { mid: m.id, vi: String(vi) } }, clientX: 10, clientY: 10, preventDefault: () => {} });
      inner._handleDragMove({ clientX: 5, clientY: 5, pointerType: 'mouse' });
      inner._endDrag({ clientX: 5, clientY: 5 });
      for (const i of [0, 4]) for (const c of [0, 1]) expect(m.points[i][c]).toBeCloseTo(5, 9);
      expect(m.points[4]).toEqual(m.points[0]);
    });
  }
});
