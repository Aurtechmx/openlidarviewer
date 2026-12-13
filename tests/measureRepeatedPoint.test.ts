/**
 * measureRepeatedPoint.test.ts
 *
 * A double-click fires two clicks on one spot. The second must not place a
 * second point there: a two-point kind would save a zero-length result, and a
 * polyline finished by double-click would gain a zero-length last segment.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import type { Vec3 } from '../src/render/navMath';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

interface Internals {
  _lastCanvas: unknown;
  _draft: { kind: string; points: Vec3[] } | null;
  _newDraft(): { kind: string; points: Vec3[] };
  _commitDraft(): void;
  _lastCamera: unknown;
  _draw: { project(p: Vec3): { x: number; y: number } };
}

async function makeController() {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setPicker((x, y) => ({ point: [x, y, 0] as Vec3, layer: undefined }));
  const inner = measure as unknown as Internals;
  inner._lastCanvas = { clientWidth: 200, clientHeight: 100, getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }) };
  measure.setActive(true);
  return { measure, inner };
}

describe('a double-click while measuring', () => {
  it('places one point, not a zero-length distance', async () => {
    const { measure, inner } = await makeController();
    measure.setKind('distance');
    measure.clickAt(20, 20);
    measure.clickAt(20, 20);
    expect(measure.getMeasurements()).toHaveLength(0);
    expect(inner._draft?.points).toHaveLength(1);
    expect(measure.hint.textContent).toMatch(/Point already placed there/);
  });

  it('finishes a polyline without a repeated last vertex', async () => {
    const { measure } = await makeController();
    measure.setKind('polyline');
    measure.clickAt(20, 20);
    measure.clickAt(120, 20);
    measure.clickAt(120, 80);
    measure.clickAt(120, 80); // the second click of the finishing double-click
    measure.finishCurrent();
    const [m] = measure.getMeasurements();
    expect(m.points).toHaveLength(3);
  });
});

describe('a double-tap while measuring', () => {
  async function touchController() {
    const made = await makeController();
    // Screen position = world X/Y, so the slop is measured in CSS px.
    made.inner._lastCamera = {};
    made.inner._draw.project = (p) => ({ x: p[0], y: p[1] });
    return made;
  }

  it('places one point when the two taps land a few px apart', async () => {
    const { measure, inner } = await touchController();
    measure.setPicker((x, y) => ({ point: [((x + 1) / 2) * 200, ((1 - y) / 2) * 100, 0] as Vec3, layer: undefined }));
    measure.setKind('distance');
    measure.notePress(20, 20, true);
    measure.clickAt(20, 20);
    measure.notePress(26, 20, true);
    measure.clickAt(26, 20);
    expect(measure.getMeasurements()).toHaveLength(0);
    expect(inner._draft?.points).toHaveLength(1);
  });

  it('still places a second point 6 px away with a mouse', async () => {
    const { measure } = await touchController();
    measure.setPicker((x, y) => ({ point: [((x + 1) / 2) * 200, ((1 - y) / 2) * 100, 0] as Vec3, layer: undefined }));
    measure.setKind('distance');
    measure.notePress(20, 20, false);
    measure.clickAt(20, 20);
    measure.notePress(26, 20, false);
    measure.clickAt(26, 20);
    expect(measure.getMeasurements()).toHaveLength(1);
  });
});

describe('points placed without a click', () => {
  it('keeps two distinct points that draw within a pixel of each other', async () => {
    const { measure, inner } = await makeController();
    // A far camera: 3 m apart on the ground is under a pixel on screen.
    inner._lastCamera = {};
    inner._draw.project = (p) => ({ x: p[0] / 1000, y: p[1] / 1000 });
    measure.setKind('distance');
    measure.addPoint([2000, 0, 0]);
    measure.addPoint([2003, 0, 0]);
    expect(measure.getMeasurements()).toHaveLength(1);
  });

  it('still refuses the same point twice', async () => {
    const { measure, inner } = await makeController();
    measure.setKind('distance');
    measure.addPoint([5, 5, 0]);
    measure.addPoint([5, 5, 0]);
    expect(measure.getMeasurements()).toHaveLength(0);
    expect(inner._draft?.points).toHaveLength(1);
  });
});

describe('a two-point measurement on one spot', () => {
  it('is not saved, and the draft stays open for a second point', async () => {
    const { measure, inner } = await makeController();
    measure.setKind('slope');
    const d = inner._newDraft();
    d.points = [[1, 2, 3], [1, 2, 3]];
    inner._draft = d;
    inner._commitDraft();
    expect(measure.getMeasurements()).toHaveLength(0);
    expect(inner._draft?.points).toHaveLength(1);
    expect(measure.hint.textContent).toMatch(/not saved/);
  });
});
