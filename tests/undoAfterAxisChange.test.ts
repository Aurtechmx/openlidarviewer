/**
 * undoAfterAxisChange.test.ts
 *
 * A file with no coordinate system is read with Y up. Once a projected system
 * is set by hand, Z is up and every volume and profile in the list is cut again
 * along Z. A corner move that is taken back after that, and a deleted or
 * cleared measurement that is put back, give the figures the same points give
 * when they are drawn now.
 */
import * as THREE from 'three/webgpu';
import { beforeAll, describe, expect, it } from 'vitest';
import { createCrsCoordinator } from '../src/app/crsCoordinator';
import { layerUpVectorResolver } from '../src/app/layerUpFrames';
import { bindMeasureUnitFrames } from '../src/app/measureLayerUnits';
import { CrsService } from '../src/geo/CrsService';
import { computeOrigin, recenter } from '../src/io/coordinateBridge';
import { PointCloud } from '../src/model/PointCloud';
import { Viewer } from '../src/render/Viewer';
import { MeasureController, type RemovedMeasurement } from '../src/render/measure/MeasureController';
import { samplePolygonVolume } from '../src/render/measure/polygonVolumeSample';
import type { Measurement } from '../src/render/measure/types';
import type { Vec3 } from '../src/render/navMath';
import { memoryPort } from './helpers/crsTestKit';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ ns: true });
  (globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, removeEventListener: () => {} };
});

const SIDE = 81;
const none = (): void => {};

/** Rolling ground of 40 by 40 m in map coordinates, opened with no coordinate system. */
function scene() {
  const pts: number[] = [];
  for (let i = 0; i < SIDE; i++) {
    for (let j = 0; j < SIDE; j++) {
      const x = i * 0.5 + 0.125, y = j * 0.5 + 0.125;
      pts.push(500_000 + x, 4_500_000 + y, 106 + 3 * Math.sin(x / 7) + 2 * Math.cos(y / 5) + 0.05 * x);
    }
  }
  const origin = computeOrigin([500_000.125, 4_500_000.125, 100]);
  const cloud = new PointCloud({ positions: recenter(Float64Array.from(pts), origin), origin, sourceFormat: 'ply', name: 'site.ply' });
  const measure = new MeasureController({ onExit: none } as never);
  const viewer = Object.create(Viewer.prototype) as Viewer;
  const fields: Record<string, unknown> = {
    _measure: measure, _clouds: new Map([['c1', { cloud, mesh: { visible: true, position: new THREE.Vector3() } }]]), _streaming: null, _upAuthority: null, layerUp: null,
    _worldUp: new THREE.Vector3(0, 1, 0), _nav: { setWorldUp: none }, _inspect: { setCoordinateContext: none }, _annotate: {},
  };
  for (const [k, value] of Object.entries(fields)) Object.defineProperty(viewer, k, { value, writable: true, configurable: true });
  const crs = new CrsService(memoryPort());
  viewer.layerUp = layerUpVectorResolver((id) => (id === 'c1' ? cloud : undefined), () => 'c1', crs);

  let readable = true;
  measure.setVolumeSampler((polygon, z, up) => (readable
    ? { record: samplePolygonVolume([{ pos: cloud.positions, placement: null } as never], cloud.positions.length, polygon as never, z, up!), residentOnly: false }
    : null));
  // The height of each end along the up axis of the scan, which is all this test reads of a chart.
  measure.setProfileSampler((a, b) => {
    const up = measure.upFor();
    const along = (p: Vec3): number => p[0] * up[0] + p[1] * up[1] + p[2] * up[2];
    return readable ? [{ distance: 0, height: along(a) }, { distance: 1, height: along(b) }] : null;
  });
  const units = bindMeasureUnitFrames(measure, {
    activeId: () => 'c1', clouds: () => ['c1'], cloud: (id: string) => (id === 'c1' ? cloud : undefined), stableIdFor: () => null, crs, realignUp: () => viewer.alignUpToLayer('c1'),
  } as never);
  crs.subscribe(() => units.onCrsChange());
  const coordinator = createCrsCoordinator({ crsService: crs, getViewer: () => viewer, isViewerReady: () => true, getActiveId: () => 'c1', debug: true, onOverrideApplied: none } as never);
  viewer.alignUpToLayer('c1', true);
  coordinator.refreshCrsForStaticCloud(cloud as never);

  const at = (i: number, j: number): Vec3 => {
    const k = (i * SIDE + j) * 3;
    return [cloud.positions[k]!, cloud.positions[k + 1]!, cloud.positions[k + 2]!];
  };
  measure.setActive(true);
  const draw = (kind: 'volume' | 'profile', points: readonly Vec3[]): Measurement => {
    measure.setKind(kind);
    for (const p of points) measure.addPoint(p);
    measure.finishCurrent();
    return measure.getMeasurements().at(-1)!;
  };
  /** Drags corner `vi` of `m` to the return `to` and lets go of it. */
  const drag = (m: Measurement, vi: number, to: Vec3): void => {
    const rect = () => ({ left: 0, top: 0, width: 200, height: 100 });
    const hand = measure as unknown as { _lastCanvas: unknown; _draw: { element: { getBoundingClientRect: unknown } }; _handlePointerDown(e: unknown): void; _handleDragMove(e: unknown): void; _endDrag(e: unknown): void };
    measure.setPicker(() => ({ point: to, layer: undefined }));
    hand._lastCanvas = { clientWidth: 200, clientHeight: 100, getBoundingClientRect: rect };
    hand._draw.element.getBoundingClientRect = rect;
    hand._handlePointerDown({ target: { dataset: { mid: m.id, vi: String(vi) } }, clientX: 50, clientY: 50, preventDefault: none });
    hand._handleDragMove({ clientX: 70, clientY: 50, pointerType: 'mouse' });
    hand._endDrag({ clientX: 70, clientY: 50 });
  };
  const row = (m: Measurement) => {
    const s = measure.getSummaries()[measure.getMeasurements().findIndex((x) => x.id === m.id)]!;
    return { value: s.value, base: s.volumeBaseLevel };
  };
  return {
    measure, at, draw, drag, row,
    setUtm: () => coordinator.handleCrsOverride({ epsg: 32633, kind: 'projected' } as never),
    unreadable: () => { readable = false; },
  };
}

type Scene = ReturnType<typeof scene>;
const RING = (s: Scene): Vec3[] => [s.at(10, 10), s.at(70, 12), s.at(66, 70), s.at(8, 60)];
const LINE = (s: Scene): Vec3[] => [s.at(10, 10), s.at(70, 12)];
const heights = (m: Measurement): (number | null)[] => m.profileChart!.map((p) => p.height);

describe('the figures of work an Undo brings back after the up axis changed', () => {
  it('are cut along the new axis for a volume whose corner move is taken back', () => {
    const s = scene();
    const m = s.draw('volume', RING(s));
    expect(m.derivedUpAxis).toBe('y');
    s.drag(m, 1, s.at(60, 30));
    s.setUtm();
    expect(m.derivedUpAxis).toBe('z');
    s.measure.undoLastPoint();
    expect(m.points[1]).toEqual(s.at(70, 12));
    expect(m.derivedUpAxis).toBe('z');
    expect(s.row(m)).toEqual(s.row(s.draw('volume', RING(s))));
  });

  it('are cut along the new axis for a profile whose end is put back', () => {
    const s = scene();
    const m = s.draw('profile', LINE(s));
    s.drag(m, 1, s.at(60, 30));
    s.setUtm();
    s.measure.undoLastPoint();
    expect(m.points[1]).toEqual(s.at(70, 12));
    expect(m.derivedUpAxis).toBe('z');
    expect(heights(m)).toEqual([s.at(10, 10)[2], s.at(70, 12)[2]]);
  });

  it('are cut along the new axis for deleted and cleared work that is put back', () => {
    const s = scene();
    const volume = s.draw('volume', RING(s));
    const profile = s.draw('profile', LINE(s));
    const one = s.measure.removeMeasurement(volume.id)!;
    s.setUtm();
    expect(s.measure.restoreMeasurement(one)).toBe(true);
    expect(volume.derivedUpAxis).toBe('z');

    const t = scene();
    const cleared: RemovedMeasurement[] = [];
    t.draw('volume', RING(t));
    t.draw('profile', LINE(t));
    t.measure.onClearAll = (removed) => cleared.push(...removed);
    t.measure.clear();
    t.setUtm();
    for (const r of cleared) expect(t.measure.restoreMeasurement(r)).toBe(true);

    for (const [on, [v, p]] of [[s, [volume, profile]], [t, t.measure.getMeasurements()]] as const) {
      expect(heights(p!)).toEqual([on.at(10, 10)[2], on.at(70, 12)[2]]);
      expect(on.row(v!)).toEqual(on.row(on.draw('volume', RING(on))));
    }
  });

  it('are withheld with the reason when they cannot be cut again', () => {
    const s = scene();
    const m = s.draw('volume', RING(s));
    s.drag(m, 1, s.at(60, 30));
    s.unreadable();
    s.setUtm();
    s.measure.undoLastPoint();
    expect(m.points[1]).toEqual(s.at(70, 12));
    expect(m.volume).toBeUndefined();
    expect(m.derivedWithheld).toContain("it was cut along Y, and this layer's up axis is now Z");
  });

  it('stay as they were when the axis did not change', () => {
    const s = scene();
    const m = s.draw('volume', RING(s));
    const before = m.volume;
    s.drag(m, 1, s.at(60, 30));
    expect(m.volume).not.toBe(before);
    s.measure.undoLastPoint();
    expect(m.volume).toBe(before);
    const gone = s.measure.removeMeasurement(m.id)!;
    s.measure.restoreMeasurement(gone);
    expect(m.volume).toBe(before);
  });
});
