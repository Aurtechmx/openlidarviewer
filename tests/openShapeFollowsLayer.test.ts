/**
 * openShapeFollowsLayer.test.ts: a shape being drawn stays open while layers
 * move, and its points move with the layer they were picked on.
 *
 * The scans, the coordinate systems, the layer placement and the Measure tool
 * are the app's own; only the volume sampler is a recorder, so a test sees when
 * a ring is sampled and where it is then.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { moveLayerWork } from '../src/app/layerWorkMove';
import type { Measurement, VolumeRecord } from '../src/render/measure/types';
import { pointInPolygon2D } from '../src/render/measure/volume';
import type { Vec3 } from '../src/render/navMath';
import { LassoVolumeTool, type LassoPoint } from '../src/ui/LassoVolumeTool';
import { FakeEl, installFakeDom } from './support/measurePanelDom';
import { gridScan, scanScene, UTM33, type ScanScene, type StoredSystems } from './support/scanScene';

beforeAll(() => {
  installFakeDom({ ns: true, textarea: true });
  (globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, removeEventListener: () => {} };
});

interface Label { readonly text: string; readonly anchor: Vec3; readonly primary: boolean }
interface Inner {
  _draft: Measurement | null;
  _buildModel(): { readonly vertices: readonly { readonly p: Vec3 }[]; readonly edges: readonly { readonly a: Vec3; readonly b: Vec3 }[]; readonly labels: readonly Label[] };
  _handlePointerDown(e: unknown): void;
  _handleDragMove(e: unknown): void;
  _applyDrag(): void;
}
const inner = (s: ScanScene): Inner => s.measure as unknown as Inner;
const draft = (s: ScanScene): readonly Vec3[] | undefined => inner(s)._draft?.points;
const hint = (s: ScanScene): string => (s.measure as unknown as { _hintEl: FakeEl })._hintEl.textContent;

const N = 21;
const at = (i: number, j: number): number => i * N + j;
const RING = [at(3, 3), at(17, 3), at(17, 17), at(3, 17)];
/** a.las declares its system. b.las, 100 m east and north and 5 m higher, declares none. */
const A: Vec3 = [500_000, 4_500_000, 100];
const B: Vec3 = [500_100, 4_500_100, 105];

function pair(stored?: StoredSystems): { s: ScanScene; a: string; b: string } {
  const s = scanScene(stored);
  const a = s.open(gridScan('a.las', A, UTM33));
  const b = s.open(gridScan('b.las', B));
  s.toasts.length = 0;
  return { s, a, b };
}
/** b.las, the active scan, gets the system of a.las, so it is placed in the frame of a.las. */
function placeB({ s, b }: { s: ScanScene; b: string }): void {
  expect(s.viewer.layerProjectOffset(b)).toBeNull();
  s.setCrs(32633);
  expect(s.viewer.layerProjectOffset(b)).toEqual([100, 100, 0]);
}
const where = (s: ScanScene, id: string, points: readonly number[]): Vec3[] => points.map((i) => s.drawn(id, i));
/** The systems of a browser where b.las was given EPSG:32633 before. */
function storedForB(): StoredSystems {
  const stored: StoredSystems = new Map();
  const s = scanScene(stored);
  s.checksum(s.open(gridScan('b.las', B)), 'd');
  s.setCrs(32633);
  return stored;
}
const APART = 'The shape being drawn had points on scans that moved apart, so it was cleared. Draw it again.';

describe('a shape being drawn on a scan that is placed in the shared frame', () => {
  it('stays open with its points on their returns, and a volume is sampled when it is finished', () => {
    const { s, a, b } = pair();
    const sampled: Vec3[][] = [];
    s.measure.setVolumeSampler((ring) => { sampled.push(ring.map((p) => [...p] as Vec3)); return { cut: 1, fill: 2, net: 1, referenceZ: 0.25 } as unknown as VolumeRecord; });
    s.tool('volume');
    s.click(b, RING);
    placeB({ s, b });
    expect(s.measure.drafting).toBe(true);
    expect(draft(s)).toEqual(where(s, b, RING));
    expect(draft(s)![0]).toEqual([103.25, 103.25, expect.closeTo(0.55, 5)]);
    expect(s.measure.getMeasurements()).toEqual([]);
    expect(sampled).toEqual([]);
    expect(s.toasts).toEqual([]);

    s.measure.finishCurrent();
    expect(sampled).toEqual([where(s, b, RING)]);
    const [volume] = s.measure.getMeasurements();
    expect(volume).toMatchObject({ kind: 'volume', name: 'Volume 1', pickLayers: [s.layer(b)], volume: { fill: 2 } });
    expect(volume!.pickLayers).not.toContain(s.layer(a));
  });

  it('measures a distance from its first point where that return is drawn', () => {
    const { s, b } = pair();
    s.tool('distance');
    s.click(b, [at(2, 2)]);
    placeB({ s, b });
    s.click(b, [at(8, 12)]);
    // 6 m east, 10 m north and 0.6 m up.
    expect(s.measure.getSummaries().map((m) => m.value.split(' · ')[0])).toEqual(['11.677 m']);
  });

  it.each(['a', 'b'] as const)('keeps an area of two points on %s.las when b.las has a measurement that moves', (on) => {
    const scene = pair();
    const { s, b } = scene;
    s.tool('distance');
    s.click(b, [0, at(20, 0)]);
    s.tool('area');
    s.click(scene[on], [0, at(20, 0)]);
    placeB(scene);
    expect(draft(s)).toEqual(where(s, scene[on], [0, at(20, 0)]));
    expect(s.measure.getMeasurements().map((m) => [m.kind, m.points])).toEqual([['distance', where(s, b, [0, at(20, 0)])]]);
    s.click(scene[on], [at(20, 20)]);
    s.measure.finishCurrent();
    expect(s.measure.getMeasurements()[1]).toMatchObject({ kind: 'area', closed: true, points: where(s, scene[on], [0, at(20, 0), at(20, 20)]), pickLayers: [s.layer(scene[on])] });
    expect(s.toasts).toEqual([]);
  });

  it.each([false, true])('leaves a polyline on the scan that stays as it is, with a measurement on b.las: %s', (worked) => {
    const scene = pair();
    const { s, a, b } = scene;
    if (worked) { s.tool('distance'); s.click(b, [0, at(20, 0)]); }
    s.tool('polyline');
    s.click(a, [0, at(5, 0), at(10, 0)]);
    const open = inner(s)._draft;
    expect(hint(s)).toMatch(/^10\.050 m · /);
    placeB(scene);
    expect(inner(s)._draft).toBe(open);
    expect(draft(s)).toEqual(where(s, a, [0, at(5, 0), at(10, 0)]));
    expect(hint(s)).toMatch(/^10\.050 m · /);
    s.click(a, [at(10, 10)]);
    s.measure.finishCurrent();
    expect(s.measure.getMeasurements().at(-1)).toMatchObject({ kind: 'polyline', points: where(s, a, [0, at(5, 0), at(10, 0), at(10, 10)]) });
  });

  it('keeps the first corner of a clip box, which is saved as a clip region', () => {
    const { s, b } = pair();
    s.tool('box');
    s.measure.boxFootprint = true;
    s.click(b, [at(2, 2)]);
    placeB({ s, b });
    expect(draft(s)).toEqual(where(s, b, [at(2, 2)]));
    s.click(b, [at(8, 12)]);
    expect(s.measure.getMeasurements()).toMatchObject([{ kind: 'box', clipRegion: true, points: where(s, b, [at(2, 2), at(8, 12)]) }]);
  });

  it('moves a shape that Undo opened again, and saving it keeps its name', () => {
    const { s, b } = pair();
    s.tool('polyline');
    s.click(b, [0, at(5, 0)]);
    s.measure.finishCurrent();
    s.click(b, [at(0, 5), at(5, 5)]);
    s.measure.finishCurrent();
    const saved = s.measure.getMeasurements()[1]!;
    s.measure.undoLastPoint();
    placeB({ s, b });
    expect(draft(s)).toEqual(where(s, b, [at(0, 5), at(5, 5)]));
    s.click(b, [at(9, 9)]);
    s.measure.finishCurrent();
    expect(s.measure.getMeasurements().map((m) => m.name)).toEqual(['Polyline 1', 'Polyline 2']);
    expect(s.measure.getMeasurements()[1]).toMatchObject({ id: saved.id, points: where(s, b, [at(0, 5), at(5, 5), at(9, 9)]) });
  });

  it('takes the last point back after the move, down to an empty shape', () => {
    const { s, b } = pair();
    s.tool('area');
    s.click(b, [0, at(20, 0), at(20, 20)]);
    placeB({ s, b });
    s.measure.undoLastPoint();
    expect(draft(s)).toEqual(where(s, b, [0, at(20, 0)]));
    s.measure.undoLastPoint();
    s.measure.undoLastPoint();
    expect(s.measure.drafting).toBe(false);
  });

  it('opens a shape saved before the move again where its returns are drawn', () => {
    const { s, b } = pair();
    s.tool('distance');
    s.click(b, [0, at(20, 0)]);
    placeB({ s, b });
    s.measure.undoLastPoint();
    expect(draft(s)).toEqual(where(s, b, [0]));
  });

  it('draws the points and the running figure at the new place, with no line to where the pointer was', () => {
    const { s, b } = pair();
    s.tool('area');
    s.click(b, [0, at(20, 0), at(20, 20)]);
    s.measure.setCursor(s.drawn(b, at(0, 20)));
    expect(hint(s)).toMatch(/^201 \(unit unverified\) · /);
    placeB({ s, b });
    const model = inner(s)._buildModel();
    expect(model.vertices.map((v) => v.p)).toEqual(where(s, b, [0, at(20, 0), at(20, 20)]));
    expect(model.edges).toHaveLength(2);
    expect(model.labels).toEqual([]);
    expect(hint(s)).toMatch(/^201\.00 m² · /);
    s.measure.setCursor(s.drawn(b, at(0, 20)));
    expect(inner(s)._buildModel().labels.map((l) => l.text)).toEqual(['402.00 m²']);
  });

  it('puts a vertex that is being dragged back before the shape moves', () => {
    const { s, b } = pair();
    s.tool('area');
    s.click(b, [0, at(20, 0), at(20, 20)]);
    const rect = (): object => ({ left: 0, top: 0, width: 200, height: 100 });
    Object.assign(s.measure, { _lastCanvas: { clientWidth: 200, clientHeight: 100, getBoundingClientRect: rect } });
    (s.measure as unknown as { _draw: { element: { getBoundingClientRect: unknown } } })._draw.element.getBoundingClientRect = rect;
    s.measure.setPicker(() => ({ point: s.drawn(b, at(9, 9)), layer: s.viewer.getCloud(b) }));
    inner(s)._handlePointerDown({ target: { dataset: { mid: inner(s)._draft!.id, vi: '1' } }, clientX: 50, clientY: 50, pointerId: 1, preventDefault: () => {} });
    inner(s)._handleDragMove({ clientX: 90, clientY: 50, pointerType: 'mouse' });
    inner(s)._applyDrag();
    expect(draft(s)![1]).toEqual(s.drawn(b, at(9, 9)));
    placeB({ s, b });
    expect(s.measure.dragging).toBe(false);
    expect(draft(s)).toEqual(where(s, b, [0, at(20, 0), at(20, 20)]));
  });

  it('moves with the scan when a stored system applies as the checksum of its file settles', () => {
    const { s, a, b } = pair(storedForB());
    s.checksum(a, 'e');
    s.tool('volume');
    s.click(b, RING);
    s.toasts.length = 0;
    expect(s.viewer.layerProjectOffset(b)).toBeNull();
    s.checksum(b, 'd');
    expect(s.viewer.layerProjectOffset(b)).toEqual([100, 100, 0]);
    expect(s.measure.getMeasurements()).toEqual([]);
    expect(draft(s)).toEqual(where(s, b, RING));
    expect(s.toasts).toEqual([]);
  });
});

describe('a shape being drawn on a streamed scan beside layers', () => {
  /** Draw with the stream open, then place b.las in the shared frame. */
  function streamed(draw: (s: ScanScene, b: string, stream: object) => void): { s: ScanScene; before: Measurement } {
    const { s, a, b } = pair(storedForB());
    s.checksum(a, 'e');
    const stream = s.stream(A, UTM33);
    s.tool('area');
    draw(s, b, stream);
    const before = inner(s)._draft!;
    s.toasts.length = 0;
    s.checksum(b, 'd');
    expect(s.viewer.layerProjectOffset(b)).toEqual([100, 100, 0]);
    return { s, before };
  }

  it('stays as it is when a layer moves', () => {
    const { s, before } = streamed((scene, _b, stream) => { for (const p of [[10, 20, 3], [40, 20, 3]] as Vec3[]) scene.measure.addPoint(p, stream); });
    expect(inner(s)._draft).toBe(before);
    expect(before).toMatchObject({ points: [[10, 20, 3], [40, 20, 3]], pickLayers: ['stream'] });
    expect(s.toasts).toEqual([]);
  });

  it('is cleared when it has a point on the layer that moves', () => {
    const { s } = streamed((scene, b, stream) => { scene.measure.addPoint([10, 20, 3], stream); scene.click(b, [0]); });
    expect(s.measure.drafting).toBe(false);
    expect(s.toasts).toEqual([APART]);
  });
});

describe('a shape being drawn on several scans', () => {
  it('is cleared with one message when one of them moves', () => {
    const { s, a, b } = pair();
    s.tool('area');
    s.click(a, [0, at(20, 0)]);
    s.click(b, [at(20, 20)]);
    placeB({ s, b });
    expect(s.measure.drafting).toBe(false);
    expect(s.measure.getMeasurements()).toEqual([]);
    expect(s.toasts).toEqual([APART]);
    expect(hint(s)).toMatch(/polygon vertices: three or more$/);
    // The next click begins a shape of its own.
    s.click(b, [at(1, 1)]);
    expect(draft(s)).toEqual(where(s, b, [at(1, 1)]));
    expect(inner(s)._draft!.pickLayers).toEqual([s.layer(b)]);
  });

  it('moves when they all move alike', () => {
    const { s, a, b } = pair();
    s.tool('area');
    s.click(a, [0, at(20, 0)]);
    s.click(b, [at(20, 20)]);
    const before = draft(s)!.map((p) => [...p] as Vec3);
    const to: Vec3 = [1, 2, 3];
    moveLayerWork([a, b].map((id) => ({ id, from: [0, 0, 0] as Vec3, to })), { viewer: s.viewer, identity: s.identity, views: [], showToast: (m) => { s.toasts.push(m); } });
    expect(draft(s)).toEqual(before.map((p) => [p[0] - 1, p[1] - 2, p[2] - 3]));
    expect(inner(s)._draft!.pickLayers).toEqual([s.layer(a), s.layer(b)]);
    expect(s.toasts).toEqual([]);
  });
});

describe('a shape being drawn on a scan that is not open', () => {
  it('is cleared with one message when a layer moves', () => {
    const { s, a, b } = pair();
    const c = s.open(gridScan('c.las', [500_300, 4_500_300, 105]));
    s.tool('area');
    s.click(b, [0, at(20, 0), at(20, 20)]);
    s.remove(b);
    expect(s.measure.drafting).toBe(true);
    expect(s.toasts).toEqual([]);
    expect([a, c]).toEqual(s.viewer.clouds());
    s.setCrs(32633);
    expect(s.viewer.layerProjectOffset(c)).toEqual([300, 300, 0]);
    expect(s.measure.drafting).toBe(false);
    expect(s.measure.getMeasurements()).toEqual([]);
    expect(s.toasts).toEqual(['The shape being drawn had points on a scan that is not open, so it was cleared. Draw it again.']);
  });

  it.each([['at the same density', 1, 21], ['at another density', 3, 7]])('goes on where the scan is drawn when its file opens again %s', (_how, step, n) => {
    const scene = pair();
    const { s, b } = scene;
    /** One file: its content fingerprint and the point count its header states. */
    const file = { sourceDigest: 'fp', declaredPointCount: 441 };
    Object.assign(s.viewer.getCloud(b)!, file);
    placeB(scene);
    const was = s.layer(b);
    s.tool('area');
    s.click(b, [0, at(20, 0)]);
    expect(draft(s)![0]).toEqual([100.25, 100.25, 0.25]);
    s.remove(b);
    expect(draft(s)![0]).toEqual([100.25, 100.25, 0.25]);
    s.toasts.length = 0;
    // The file declares no system and the picked one is not stored for it, so it is drawn from its own origin.
    const again = s.open(Object.assign(gridScan('b.las', B, undefined, step, n), file));
    expect(s.viewer.layerProjectOffset(again)).toBeNull();
    expect(s.layer(again) === was).toBe(n === 21);
    expect(draft(s)).toEqual([[0.25, 0.25, 0.25], [20.25, 0.25, 2.25]]);
    expect(inner(s)._draft!.pickLayers).toEqual([s.layer(again)]);
    expect(s.toasts).toEqual([]);
  });
});

describe('a shape being drawn while one scan is open', () => {
  it('names no scan and moves with that scan', () => {
    const { s, a, b } = pair();
    placeB({ s, b });
    s.remove(a);
    expect(s.viewer.layerProjectOffset(b)).toEqual([100, 100, 0]);
    s.tool('area');
    s.click(b, [0, at(20, 0)]);
    expect(inner(s)._draft!.pickLayers).toBeUndefined();
    const before = s.drawn(b, 0);
    s.setCrs(32631);
    expect(s.drawn(b, 0)).not.toEqual(before);
    expect(draft(s)).toEqual(where(s, b, [0, at(20, 0)]));
    expect(inner(s)._draft!.pickLayers).toBeUndefined();
    expect(inner(s)._draft!.owner).toBeUndefined();
  });
});

describe('a lasso being drawn', () => {
  it('goes round the same returns when its scan moves, since the camera moves with the scan', () => {
    const { s, b } = pair();
    s.lookAt(s.drawn(b, at(10, 10)), 40);
    (globalThis as { getComputedStyle?: unknown }).getComputedStyle = () => ({ getPropertyValue: () => '' });
    const canvas = Object.assign(new FakeEl('canvas'), { getBoundingClientRect: () => ({ left: 0, top: 0 }) });
    const stage = new FakeEl('div');
    stage.append(canvas);
    const strokes: (readonly LassoPoint[])[] = [];
    const lasso = new LassoVolumeTool(canvas as unknown as HTMLCanvasElement, { onCommit: (stroke) => { strokes.push(stroke); } });
    lasso.enable();
    const overlay = Object.assign(stage.children[1]!, { hasPointerCapture: () => false });
    /** Corner `k` of RING on the canvas, half a step outside its return. */
    const corner = (k: number): LassoPoint => {
      const [x, y, z] = s.drawn(b, RING[k]!);
      return s.onCanvas([x + [-0.5, 0.5, 0.5, -0.5][k]!, y + [-0.5, -0.5, 0.5, 0.5][k]!, z]);
    };
    const inside = (ring: readonly LassoPoint[]): number[] => Array.from({ length: N * N }, (_, i) => i)
      .filter((i) => { const p = s.onCanvas(s.drawn(b, i)); return pointInPolygon2D(p.x, p.y, ring); });
    const pointer = (type: string, k: number): void => {
      const { x, y } = corner(k);
      overlay.dispatchEvent({ type, clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', button: 0, preventDefault: () => {} });
    };
    const returns = inside([0, 1, 2, 3].map(corner));
    expect(returns).toHaveLength(15 * 15);
    pointer('pointerdown', 0);
    pointer('pointermove', 1);
    placeB({ s, b });
    pointer('pointermove', 2);
    pointer('pointermove', 3);
    pointer('pointerup', 3);
    expect(strokes).toHaveLength(1);
    expect(inside(strokes[0]!)).toEqual(returns);
    expect(s.toasts).toEqual([]);
  });
});

describe('opening a session while a shape is being drawn', () => {
  it('drops the shape', () => {
    const { s, b } = pair();
    s.tool('area');
    s.click(b, [0, at(20, 0), at(20, 20)]);
    s.measure.loadMeasurements([]);
    expect(s.measure.drafting).toBe(false);
  });
});
